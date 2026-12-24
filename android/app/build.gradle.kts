import java.util.Properties
import javax.inject.Inject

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
        versionCode = 2
        versionName = "1.1"
        ndk { abiFilters += "arm64-v8a" } // o reconhecedor de voz é código nativo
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

dependencies {
    implementation("com.alphacephei:vosk-android:0.3.75@aar")
    implementation("net.java.dev.jna:jna:5.18.1@aar")
    testImplementation("junit:junit:4.13.2")
}

/** Põe no app o mesmo modelo de voz que o PC usa para reconhecer "Kiki" sem internet. */
abstract class WakeModelTask @Inject constructor(
    private val files: FileSystemOperations,
    private val archives: ArchiveOperations,
) : DefaultTask() {
    @get:InputFile
    abstract val archive: RegularFileProperty

    @get:OutputDirectory
    abstract val output: DirectoryProperty

    @TaskAction
    fun unpack() {
        files.sync {
            from(archives.tarTree(archive))
            into(output)
            eachFile { path = path.replaceBefore("/", "vosk-model") }
            includeEmptyDirs = false
        }
        // O Vosk copia o modelo para o armazenamento do app e refaz a cópia quando este texto muda
        output.file("vosk-model/uuid").get().asFile.writeText("small-pt-0.3")
    }
}

// Se o arquivo faltar, baixe com 'npm run setup:model' na pasta desktop/
val wakeModel = tasks.register<WakeModelTask>("wakeModel") {
    archive.set(rootProject.file("../desktop/models/vosk-model-small-pt.tar.gz"))
}
androidComponents.onVariants { variant ->
    variant.sources.assets?.addGeneratedSourceDirectory(wakeModel, WakeModelTask::output)
}
