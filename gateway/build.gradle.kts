plugins {
    `java-library`
}

java {
    toolchain {
        languageVersion.set(org.gradle.jvm.toolchain.JavaLanguageVersion.of(rootProject.extra["java_version"] as Int))
    }
}

val sdk = rootProject.extra["sdk_version"]

dependencies {
    compileOnly("com.inductiveautomation.ignitionsdk:ignition-common:$sdk")
    compileOnly("com.inductiveautomation.ignitionsdk:gateway-api:$sdk")
    compileOnly("com.inductiveautomation.ignitionsdk:perspective-common:$sdk")
    compileOnly("com.inductiveautomation.ignitionsdk:perspective-gateway:$sdk")
    compileOnly(project(":common"))
    // Bundle the web (React/TypeScript) front-end resources into the gateway scope.
    modlImplementation(project(":web"))

    testImplementation(platform("org.junit:junit-bom:5.10.2"))
    testImplementation("org.junit.jupiter:junit-jupiter")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
    // compileOnly deps are not on the test classpath: redeclare what tests touch.
    testImplementation("com.inductiveautomation.ignitionsdk:ignition-common:$sdk")
    testImplementation("com.inductiveautomation.ignitionsdk:gateway-api:$sdk")
    testImplementation(project(":common"))
    // A real JDBC database for the persistence tests (in memory, no server).
    testImplementation("org.xerial:sqlite-jdbc:3.46.1.3")
    testImplementation("com.h2database:h2:2.5.252")
}

tasks.test {
    useJUnitPlatform()
}
