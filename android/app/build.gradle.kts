import java.util.Properties

plugins {
    id("com.android.application") // já inclui o Kotlin
}

// Para testar com um servidor no PC: gradlew installDebug -PkikiUrl=http://localhost:3001
val kikiUrl = providers.gradleProperty("kikiUrl").orElse("https://kiki.diogosns.workers.dev")

// Sinais da luz do quarto (luz.ligar e luz.desligar), só em local.properties: o repositório é público
val localProperties = Properties().apply {
    rootProject.file("local.properties").takeIf { it.exists() }?.reader()?.use(::load)
}

android {
    namespace = "io.github.diogosns.kiki"
    compileSdk = 36
    buildToolsVersion = "37.0.0"

    defaultConfig {
        applicationId = "io.github.diogosns.kiki"
        minSdk = 33 // Android 13
        targetSdk = 36
        versionCode = 1
        versionName = "1.0"
        buildConfigField("String", "KIKI_URL", "\"${kikiUrl.get()}\"")
        buildConfigField("String", "LIGHT_ON", "\"${localProperties.getProperty("luz.ligar", "")}\"")
        buildConfigField("String", "LIGHT_OFF", "\"${localProperties.getProperty("luz.desligar", "")}\"")
    }

    buildFeatures {
        buildConfig = true
    }

    buildTypes {
        release {
            // Uso pessoal, instalado pelo cabo: a chave de teste deste PC basta.
            // Para a Play Store seria preciso criar uma chave própria.
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
