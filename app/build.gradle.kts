plugins { id("com.android.application") }

android {
    namespace = "com.chutki.rider"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.chutki.rider"
        minSdk = 24
        targetSdk = 34
        versionCode = (project.findProperty("APP_VERSION_CODE")?.toString() ?: "1").toInt()
        versionName = project.findProperty("APP_VERSION_NAME")?.toString() ?: "1.0.0"
        buildConfigField("String", "API_BASE_URL", "\"https://chutki-api.nurhussainpramanik15.workers.dev\"")
    }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.appcompat:appcompat:1.6.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("androidx.core:core:1.12.0")
}
