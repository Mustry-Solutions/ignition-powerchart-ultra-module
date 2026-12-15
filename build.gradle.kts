plugins {
    id("io.ia.sdk.modl") version("0.5.0")
}

/*
 * The oldest Ignition release the module runs on, and the SDK it is compiled against: compiling
 * against the oldest one keeps every platform class and method it calls present on every 8.3 release.
 * CI also compiles and tests against a newer SDK (-PignitionSdk=8.3.6) so a change in a later one shows.
 */
val min_ignition_version = "8.3.0"
val sdk_version by extra((project.findProperty("ignitionSdk") as String?) ?: min_ignition_version)

/*
 * Another Ignition line (ops/ignition-2027.env) is built with -PignitionSdk=<its SDK> and
 * -PignitionJava=<its Java>: Ignition gates modules on the year version, so one .modl cannot load on
 * both 8.3 and 2027, and 2027's SDK is Java 25 bytecode. A build against a prerelease SDK says so
 * wherever an installer looks: the file name, the gateway's module list and the module description.
 */
val java_version by extra(((project.findProperty("ignitionJava") as String?) ?: "17").toInt())
val default_line = sdk_version.startsWith("8.")
val prerelease_sdk = sdk_version.contains("-")

allprojects {
    // The release workflow passes -PreleaseVersion=<tag>. Local and main-branch
    // builds carry a SNAPSHOT so a dev .modl is never mistaken for a release.
    version = (project.findProperty("releaseVersion") as String?)?.removePrefix("v") ?: "0.1.0-SNAPSHOT"
}

ignitionModule {
    name.set("PowerChart Ultra" + if (prerelease_sdk) " (BETA for Ignition $sdk_version)" else "")
    fileName.set("PowerChart-Ultra" + if (default_line) "" else "-ignition-$sdk_version")
    id.set("com.mustrysolutions.powerchartultra")

    /*
     * Ignition's module.xml version parser accepts only a numeric x.y.z, so the
     * SNAPSHOT suffix is dropped here. The release workflow rejects prerelease tags, and passes
     * a plain x.y.z for a beta build too (vX.Y.Z-ignition<sdk>): a fourth field would sort above
     * the final x.y.z.
     */
    moduleVersion.set(project.provider { project.version.toString().substringBefore("-") })

    moduleDescription.set(
        (if (prerelease_sdk) "BETA build for Ignition $sdk_version, not for production. " else "") +
        "PowerChart Ultra: a Perspective trend component on Apache ECharts with raw historian data, " +
        "one time model, readable axes, bound pens, calculated pens, and saved charts shared by URL, " +
        "privately or with roles. Free and open source (Apache-2.0) by Mustry Solutions."
    )

    // Numeric only: the modl plugin fails on a "-beta3" suffix. An 8.3 build against a newer
    // 8.3 SDK (CI) still runs from 8.3.0.
    requiredIgnitionVersion.set(if (default_line) min_ignition_version else sdk_version.substringBefore("-"))

    projectScopes.putAll(mapOf(
        ":common" to "GD",
        ":designer" to "D",
        ":gateway" to "G"
    ))

    moduleDependencies.set(mapOf<String, String>())

    moduleDependencySpecs {
        register("com.inductiveautomation.perspective") {
            scope = "GD"
            required = true
        }
    }

    hooks.putAll(mapOf(
        "com.mustrysolutions.powerchartultra.gateway.PowerChartUltraGatewayHook" to "G",
        "com.mustrysolutions.powerchartultra.designer.PowerChartUltraDesignerHook" to "D"
    ))

    // Free module: Apache-2.0, no trial or activation.
    freeModule.set(true)

    // Sign only when -Pignition.signing.* is supplied (the ops/ scripts pass the dev keystore).
    skipModlSigning.set(!project.hasProperty("ignition.signing.keystoreFile"))
}

// The EULA ships inside the .modl and is shown at install time. The plugin has no
// `license` property, so the file is staged into the module content and referenced
// from module.xml.
tasks.named("assembleModlStructure") {
    doLast {
        copy {
            from("license.html")
            into(layout.buildDirectory.dir("moduleContent"))
        }
    }
}

tasks.named("zipModule") {
    doFirst {
        val moduleXml = layout.buildDirectory.file("moduleContent/module.xml").get().asFile
        val content = moduleXml.readText()
        if (!content.contains("<license>")) {
            moduleXml.writeText(
                content.replace("</module>", "\t\t<license>license.html</license>\n\t</module>")
            )
        }
    }
}
