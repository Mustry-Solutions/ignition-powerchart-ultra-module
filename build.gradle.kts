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

allprojects {
    // The release workflow passes -PreleaseVersion=<tag>. Local and main-branch
    // builds carry a SNAPSHOT so a dev .modl is never mistaken for a release.
    version = (project.findProperty("releaseVersion") as String?)?.removePrefix("v") ?: "0.1.0-SNAPSHOT"
}

ignitionModule {
    name.set("PowerChart Ultra")
    fileName.set("PowerChart-Ultra")
    id.set("com.mustrysolutions.powerchartultra")

    /*
     * Ignition's module.xml version parser accepts only a numeric x.y.z, so the
     * SNAPSHOT suffix is dropped here. The release workflow rejects prerelease tags.
     */
    moduleVersion.set(project.provider { project.version.toString().substringBefore("-") })

    moduleDescription.set(
        "PowerChart Ultra: a Perspective trend component on Apache ECharts with raw historian data, " +
        "one time model, readable axes, bound pens, calculated pens, and saved charts shared by URL, " +
        "privately or with roles. Free and open source (Apache-2.0) by Mustry Solutions."
    )

    requiredIgnitionVersion.set(min_ignition_version)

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
