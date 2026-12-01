package com.mustrysolutions.powerchartultra.common;

import java.awt.BasicStroke;
import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.util.List;
import java.util.Set;

import javax.swing.ImageIcon;

import com.inductiveautomation.ignition.common.jsonschema.JsonSchema;
import com.inductiveautomation.perspective.common.api.BrowserResource;
import com.inductiveautomation.perspective.common.api.ComponentDescriptor;
import com.inductiveautomation.perspective.common.api.ComponentDescriptorImpl;
import com.inductiveautomation.perspective.common.api.ComponentEventDescriptor;

/**
 * Module-wide constants shared by the gateway, designer and common scopes, and the
 * one place the component descriptor is assembled.
 */
public final class PowerChartUltraModule {

    /** Module id: must match {@code id} in the root build.gradle.kts. */
    public static final String MODULE_ID = "com.mustrysolutions.powerchartultra";

    /** Web resources are served at {@code /res/<URL_ALIAS>/}, routes at {@code /data/<URL_ALIAS>/}. */
    public static final String URL_ALIAS = "powerchart-ultra";

    /** Prefix of every logger name in the module. */
    public static final String LOGGER_PREFIX = "PowerChartUltra";

    /** Palette category in the Designer. */
    public static final String COMPONENT_CATEGORY = "Mustry Solutions";

    /** Component id: must match COMPONENT_TYPE in web/typescript/component/PowerChartUltra.tsx. */
    public static final String COMPONENT_ID = "mustrysolutions.powerchartultra.chart";

    /** The time range component's id: must match TIME_RANGE_TYPE in web/typescript/component/TimeRange.tsx. */
    public static final String TIME_RANGE_ID = "mustrysolutions.powerchartultra.timerange";

    /** The JS and CSS bundles Perspective loads for the component. */
    public static final Set<BrowserResource> BROWSER_RESOURCES = Set.of(
        new BrowserResource("powerchart-ultra-js",
            String.format("/res/%s/PowerChartUltra.js", URL_ALIAS), BrowserResource.ResourceType.JS),
        new BrowserResource("powerchart-ultra-css",
            String.format("/res/%s/PowerChartUltra.css", URL_ALIAS), BrowserResource.ResourceType.CSS));

    private PowerChartUltraModule() {
    }

    /** Parse a JSON schema bundled in the common resources. */
    public static JsonSchema schema(String resourcePath) {
        return JsonSchema.parse(PowerChartUltraModule.class.getResourceAsStream(resourcePath));
    }

    /** A component event whose payload schema lives in the common resources. */
    public static ComponentEventDescriptor event(String name, String description, String schemaResource) {
        return new ComponentEventDescriptor(name, description, schema(schemaResource));
    }

    /** The PowerChart Ultra component descriptor. */
    public static final ComponentDescriptor DESCRIPTOR = descriptor();

    /** The time range component: the chart's time picker on its own, for the top of a dashboard. */
    public static final ComponentDescriptor TIME_RANGE = timeRange();

    /** Every component this module ships: both hooks register this list. */
    public static final List<ComponentDescriptor> COMPONENTS = List.of(DESCRIPTOR, TIME_RANGE);

    private static ComponentDescriptor timeRange() {
        BufferedImage icon = paletteIcon();
        return ComponentDescriptorImpl.ComponentBuilder.newBuilder()
            .setPaletteCategory(COMPONENT_CATEGORY)
            .setId(TIME_RANGE_ID)
            .setModuleId(MODULE_ID)
            .setSchema(schema("/powerchartultra.timerange.props.json"))
            .setDefaultProps(ComponentDefaults.props("/powerchartultra.timerange.props.json"))
            .setName("PowerChart Ultra Time Range")
            .setIcon(new ImageIcon(icon))
            .addPaletteEntry("", "PowerChart Ultra Time Range",
                "The chart's time picker on its own: put it at the top of a dashboard and bind the charts' "
                    + "range prop to its value. Writes from, to, start, end, live and label.",
                icon, null)
            .setDefaultMetaName("timeRange")
            .setResources(BROWSER_RESOURCES)
            .build();
    }

    private static ComponentDescriptor descriptor() {
        BufferedImage icon = paletteIcon();
        return ComponentDescriptorImpl.ComponentBuilder.newBuilder()
            .setPaletteCategory(COMPONENT_CATEGORY)
            .setId(COMPONENT_ID)
            .setModuleId(MODULE_ID)
            .setSchema(schema("/powerchartultra.props.json"))
            .setDefaultProps(ComponentDefaults.props("/powerchartultra.props.json"))
            .setName("PowerChart Ultra")
            .setIcon(new ImageIcon(icon))
            .addPaletteEntry("", "PowerChart Ultra",
                "Trend historian tags and bound data: raw data, one time model, per-unit axes, "
                    + "x-trace, calculated pens, export, and saved charts shared by URL.",
                icon, null)
            .setDefaultMetaName("powerChartUltra")
            .setResources(BROWSER_RESOURCES)
            .setEvents(List.of(
                event("onChartSaved",
                    "Fires after the user saves a chart (also Save a copy). Payload: { chartId, title }.",
                    "/powerchartultra.onchartsaved.event.json"),
                event("onChartDeleted",
                    "Fires after the user deletes a chart. Payload: { chartId }.",
                    "/powerchartultra.onchartdeleted.event.json")))
            .build();
    }

    /** A 16x16 palette icon drawn with Java2D: two trend lines over an axis. */
    static BufferedImage paletteIcon() {
        int s = 16;
        BufferedImage img = new BufferedImage(s, s, BufferedImage.TYPE_INT_ARGB);
        Graphics2D g = img.createGraphics();
        g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
        g.setColor(new Color(0x53, 0x53, 0x53));
        g.setStroke(new BasicStroke(1.2f));
        g.drawLine(2, 2, 2, 14);
        g.drawLine(2, 14, 15, 14);
        g.setColor(new Color(0x1f, 0x77, 0xb4));
        g.setStroke(new BasicStroke(1.6f));
        g.drawPolyline(new int[] {3, 6, 9, 12, 15}, new int[] {11, 6, 9, 4, 6}, 5);
        g.setColor(new Color(0xd6, 0x27, 0x28));
        g.drawPolyline(new int[] {3, 7, 11, 15}, new int[] {13, 11, 12, 9}, 4);
        g.dispose();
        return img;
    }
}
