import { z } from "zod";
import type { ToolDefinition } from "./types.js";

const WeatherArgsSchema = z.object({
  city: z.string().trim().min(1).optional(),
});

/** Traduz códigos WMO da Open-Meteo para descrições naturais em português. */
export function describeWmoCode(code: number): string {
  if (code === 0) return "céu limpo";
  if (code <= 2) return "parcialmente nublado";
  if (code === 3) return "nublado";
  if (code === 45 || code === 48) return "nevoeiro";
  if (code >= 51 && code <= 57) return "garoa";
  if (code >= 61 && code <= 67) return "chuva";
  if (code >= 71 && code <= 77) return "neve";
  if (code >= 80 && code <= 82) return "pancadas de chuva";
  if (code >= 95) return "tempestade com trovoadas";
  return "tempo variável";
}

interface GeoPoint {
  latitude: number;
  longitude: number;
  label: string;
}

function normalizeGeo(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/** Resolve o nome de uma cidade para coordenadas via Open-Meteo Geocoding (grátis, sem chave). */
async function geocodeCity(
  cityQuery: string,
  signal: AbortSignal,
): Promise<GeoPoint> {
  // Open-Meteo busca melhor pelo nome puro da cidade; usamos o restante (estado/país) para desambiguar
  const [rawCity, ...restParts] = cityQuery.split(",");
  const cleanName = rawCity?.trim() || cityQuery;
  const regionHint = normalizeGeo(restParts.join(" "));
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cleanName)}&count=5&language=pt&format=json`;

  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`Falha ao buscar cidade "${cityQuery}" (HTTP ${response.status}).`);
  }

  const data = (await response.json()) as {
    results?: Array<{
      name: string;
      admin1?: string;
      country?: string;
      country_code?: string;
      latitude: number;
      longitude: number;
    }>;
  };

  const results = data.results ?? [];
  if (results.length === 0) {
    throw new Error(`Não encontrei a cidade "${cityQuery}".`);
  }

  // 1. Se o usuário informou estado/país (ex.: "Toledo, Paraná"), prioriza correspondência de região
  // 2. Caso contrário, prioriza cidades no Brasil (evita "Toledo" cair na Espanha)
  const hit =
    (regionHint
      ? results.find((r) => {
          const haystack = normalizeGeo(`${r.admin1 ?? ""} ${r.country ?? ""}`);
          return haystack.includes(regionHint);
        })
      : undefined) ??
    results.find((r) => r.country_code?.toUpperCase() === "BR") ??
    results[0]!;

  const label = [hit.name, hit.admin1].filter(Boolean).join(", ");
  return {
    latitude: hit.latitude,
    longitude: hit.longitude,
    label,
  };
}

/**
 * Ferramenta de Previsão do Tempo usando Open-Meteo (100% gratuita, sem API key).
 *
 * Cascata de localização:
 * 1. Cidade informada explicitamente na pergunta (ex.: "vai chover em Londrina?");
 * 2. Coordenadas atuais enviadas pelo dispositivo (navegador ou Cloudflare `request.cf`);
 * 3. Cidade padrão do perfil do usuário (carregada do profile.json local).
 */
export const weatherTool: ToolDefinition<z.infer<typeof WeatherArgsSchema>> = {
  name: "get_weather",
  description:
    "Consulta o clima atual e a previsão do tempo (temperatura, máxima, mínima e chance de chuva para hoje e amanhã). Se o usuário não especificar cidade, usa a localização atual dele.",
  activity: "checking_weather",
  jsonSchema: {
    type: "object",
    properties: {
      city: {
        type: "string",
        description:
          "Nome opcional da cidade (ex.: 'Londrina', 'São Paulo'). Omita se o usuário perguntar sobre o tempo local.",
      },
    },
  },
  argsSchema: WeatherArgsSchema,

  async execute(args, ctx) {
    let point: GeoPoint;

    if (args.city) {
      point = await geocodeCity(args.city, ctx.signal);
    } else if (ctx.location) {
      point = {
        latitude: ctx.location.latitude,
        longitude: ctx.location.longitude,
        label: ctx.location.city ?? ctx.defaultCity ?? "sua localização atual",
      };
    } else {
      const fallbackCity = ctx.defaultCity ?? "São Paulo";
      point = await geocodeCity(fallbackCity, ctx.signal);
    }

    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${point.latitude}&longitude=${point.longitude}` +
      `&current=temperature_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum` +
      `&timezone=${encodeURIComponent(ctx.timeZone)}&forecast_days=2`;

    const response = await fetch(url, { signal: ctx.signal });
    if (!response.ok) {
      throw new Error(`Open-Meteo erro HTTP ${response.status}.`);
    }

    const data = (await response.json()) as {
      current?: {
        temperature_2m?: number;
        apparent_temperature?: number;
        precipitation?: number;
        weather_code?: number;
        wind_speed_10m?: number;
      };
      daily?: {
        time?: string[];
        weather_code?: number[];
        temperature_2m_max?: number[];
        temperature_2m_min?: number[];
        precipitation_probability_max?: number[];
        precipitation_sum?: number[];
      };
    };

    const cur = data.current ?? {};
    const daily = data.daily ?? {};

    return JSON.stringify({
      location: point.label,
      now: {
        temperatureC: cur.temperature_2m,
        feelsLikeC: cur.apparent_temperature,
        condition: describeWmoCode(cur.weather_code ?? 0),
        precipitationMm: cur.precipitation,
        windKmh: cur.wind_speed_10m,
      },
      today: {
        date: daily.time?.[0],
        condition: describeWmoCode(daily.weather_code?.[0] ?? 0),
        maxC: daily.temperature_2m_max?.[0],
        minC: daily.temperature_2m_min?.[0],
        rainProbabilityPct: daily.precipitation_probability_max?.[0],
        precipitationMm: daily.precipitation_sum?.[0],
      },
      tomorrow: {
        date: daily.time?.[1],
        condition: describeWmoCode(daily.weather_code?.[1] ?? 0),
        maxC: daily.temperature_2m_max?.[1],
        minC: daily.temperature_2m_min?.[1],
        rainProbabilityPct: daily.precipitation_probability_max?.[1],
        precipitationMm: daily.precipitation_sum?.[1],
      },
    });
  },
};
