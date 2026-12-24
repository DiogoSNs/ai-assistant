import type { GoogleAuthManager } from "../integrations/googleAuth.js";
import type { PcControlProvider } from "../integrations/pcControl.js";
import type { SmartHomeProvider } from "../integrations/smartHome.js";
import type { SpotifyAuthManager } from "../integrations/spotifyAuth.js";
import { dateTimeTool } from "./dateTimeTool.js";
import { createGoogleCalendarTools } from "./google/calendarTools.js";
import { createGmailReadTool } from "./google/gmailTools.js";
import { createGoogleTasksTools } from "./google/tasksTools.js";
import { createJokeTool } from "./jokeTool.js";
import { createLongTermMemoryTools } from "./memoryTools.js";
import { createPcControlTool } from "./pcTools.js";
import { reminderTool } from "./reminderTool.js";
import { ToolRegistry } from "./registry.js";
import { createSelfConfigTools } from "./selfConfigTools.js";
import { createSmartHomeTools } from "./smartHomeTools.js";
import { createSpotifyTools } from "./spotify/spotifyTools.js";
import { timerTool } from "./timerTool.js";
import { assistantVolumeTool } from "./volumeTool.js";
import { weatherTool } from "./weatherTool.js";
import { createWebSearchTool } from "./webSearchTool.js";

export interface ToolCatalogOptions {
  tavilyApiKey?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  /** Onde ficam as notas; sem isso, usa o arquivo local padrão. */
  noteStore?: Parameters<typeof createLongTermMemoryTools>[0];
  googleAuth?: GoogleAuthManager;
  spotifyAuth?: SpotifyAuthManager;
  smartHome?: SmartHomeProvider;
  pcControl?: PcControlProvider;
}

/**
 * Catálogo único de ferramentas da Kiki, usado no PC (Node) e na nuvem (Worker).
 * Ferramenta nova entra aqui e passa a existir nos dois lugares.
 */
export function createToolCatalog(options: ToolCatalogOptions): ToolRegistry {
  const { googleAuth, spotifyAuth, smartHome, pcControl } = options;
  const tavilyApiKey = options.tavilyApiKey?.trim();
  const geminiApiKey = options.geminiApiKey?.trim();

  const tools = new ToolRegistry();
  tools.register(dateTimeTool);
  tools.register(weatherTool);
  tools.register(
    createWebSearchTool({
      tavilyApiKey,
      geminiApiKey,
      geminiModel: options.geminiModel?.trim(),
    }),
  );
  if (tavilyApiKey) tools.register(createJokeTool(tavilyApiKey));
  tools.register(timerTool);
  tools.register(reminderTool);
  tools.register(assistantVolumeTool);

  // Memória de longo prazo ("Kiki, lembra que...")
  for (const memTool of createLongTermMemoryTools(options.noteStore)) {
    tools.register(memTool);
  }

  if (googleAuth) {
    const [listEvents, createEvent] = createGoogleCalendarTools(googleAuth);
    const [listTasks, createTask] = createGoogleTasksTools(googleAuth);
    tools.register(listEvents);
    tools.register(createEvent);
    tools.register(createGmailReadTool(googleAuth));
    tools.register(listTasks);
    tools.register(createTask);
  }

  if (spotifyAuth) {
    for (const spTool of createSpotifyTools(spotifyAuth)) {
      tools.register(spTool);
    }
  }

  if (smartHome) {
    for (const shTool of createSmartHomeTools(smartHome)) {
      tools.register(shTool);
    }
  }

  if (pcControl) {
    tools.register(createPcControlTool(pcControl));
  }

  // Auto-conhecimento e autoconfiguração da Kiki por voz
  for (const selfTool of createSelfConfigTools({
    hasTavilySearch: Boolean(tavilyApiKey),
    hasGeminiSearch: Boolean(geminiApiKey),
    googleAuth,
    spotifyAuth,
    smartHome,
    pcControl,
  })) {
    tools.register(selfTool);
  }

  return tools;
}
