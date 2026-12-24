plugins {
    id("com.android.application") // já inclui o Kotlin
}

// Para testar com um servidor no PC: gradlew installDebug -PkikiUrl=http://localhost:3001
val kikiUrl = providers.gradleProperty("kikiUrl").orElse("https://kiki.diogosns.workers.dev")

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
