package com.mustrysolutions.powerchartultra.gateway.config;

import java.util.List;
import java.util.Objects;

import com.inductiveautomation.ignition.common.gson.reflect.TypeToken;
import com.inductiveautomation.ignition.common.resourcecollection.ResourceType;
import com.inductiveautomation.ignition.gateway.config.ResourceTypeMeta;
import com.inductiveautomation.ignition.gateway.dataroutes.openapi.annotations.DefaultValue;
import com.inductiveautomation.ignition.gateway.dataroutes.openapi.annotations.Description;
import com.inductiveautomation.ignition.gateway.dataroutes.openapi.annotations.FormCategory;
import com.inductiveautomation.ignition.gateway.dataroutes.openapi.annotations.FormField;
import com.inductiveautomation.ignition.gateway.dataroutes.openapi.annotations.Label;
import com.inductiveautomation.ignition.gateway.dataroutes.openapi.annotations.ListType;
import com.inductiveautomation.ignition.gateway.dataroutes.openapi.annotations.Maximum;
import com.inductiveautomation.ignition.gateway.dataroutes.openapi.annotations.Minimum;
import com.inductiveautomation.ignition.gateway.dataroutes.openapi.annotations.Pattern;
import com.inductiveautomation.ignition.gateway.web.nav.FormFieldType;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartPermissions;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartTags;
import com.mustrysolutions.powerchartultra.gateway.charts.TablePrefix;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules;

/**
 * A named PowerChart Ultra configuration, a gateway config resource stored at
 * {@code data/config/resources/core/com.mustrysolutions.powerchartultra/configuration/<name>/config.json}.
 * The component's {@code configuration} prop names one.
 *
 * <p>The annotations describe the fields for the platform's resource REST API
 * ({@code /data/api/v1/resources/com.mustrysolutions.powerchartultra/configuration}) and for the
 * gateway page, whose form is generated from them ({@code web/ConfigurationForm}). Category names
 * are matched in upper case by the form, as the platform does.
 *
 * @param databaseConnection Ignition database connection for saved charts; blank: charts cannot be saved
 * @param tablePrefix put in front of every table name (letters, digits, underscores)
 * @param switchChartStorage set in the one submission that confirms a change of database connection or table
 *     prefix on a configuration with saved charts (see {@link ConfigurationRules}); never kept (see
 *     {@link Configurations}), so it never confirms a later change
 * @param adminRole users with this role manage every chart
 * @param saveRoles roles that may save charts; empty: every signed-in user
 * @param shareRoles roles that may share charts; empty: everyone who may save
 * @param historianProviders historian providers pens may read from; empty: all
 * @param browseRoots tag paths the browser starts at and pens must be under, such as [default]Plant; empty: every tag provider but [System]
 * @param excludedTagPaths tag paths and their descendants to hide from the tag browser and disallow as pens
 * @param hideTagsWithoutHistory the tag browser and search leave out tags that store no history; false: they show,
 *     marked live, and chart live values only
 * @param maxPens most pens on one chart; null: {@link #UNSET_MAX_PENS}
 * @param maxRangeDays longest time range, in days; null: no limit
 * @param alarmJournal alarm journal for the alarm overlay; blank: no alarm overlay
 * @param maxExportPoints most points in one export; null: the gateway's ceiling of 20,000,000
 * @param noteRoles roles that may add, change and remove notes (historian annotations); empty: everyone who may save
 * @param stateColors colours of step-lane states for every chart of this configuration, one per entry as
 *     {@code "Cleaning = #2f6fb0"} (a state's value or label, then a #rrggbb colour); empty: automatic colours
 * @param chartTags tags offered for saved charts, one per entry, listed first wherever tags are picked
 * @param usersCreateTags users may tag charts with tags of their own; false: only {@code chartTags}. Left
 *     out (a configuration from before tags): true
 */
public record ChartConfiguration(
    @FormCategory(SAVED_CHARTS)
    @Label("Database Connection")
    @FormField(FormFieldType.SELECT)
    @Description("Saved charts are stored in this Ignition database connection; tables are created and "
        + "extended automatically. None: charts can be explored and shared as links, not saved. Changing it on "
        + "a configuration with saved charts hides them all: they stay in the old tables (changing back shows "
        + "them again), and Save asks you to confirm it with Switch Chart Storage.")
    String databaseConnection,

    @FormCategory(SAVED_CHARTS)
    @Label("Table Prefix")
    @FormField(FormFieldType.TEXT)
    @DefaultValue(TablePrefix.DEFAULT)
    @Pattern(TablePrefix.PATTERN)
    @Description("Put in front of every table name, such as pcu_ for pcu_chart: a letter, then letters, digits "
        + "and underscores, at most 20. Two configurations on one database need different prefixes. Changing it "
        + "on a configuration with saved charts hides them all, as a database change does, and Save asks you "
        + "to confirm it with Switch Chart Storage.")
    String tablePrefix,

    @FormCategory(SAVED_CHARTS)
    @Label("Switch Chart Storage")
    @FormField(FormFieldType.CHECKBOX)
    @Description("Only for a change of Database Connection or Table Prefix on a configuration with saved charts: "
        + "tick it to switch in this Save. The charts then stop showing; they stay in the old tables, and changing "
        + "back shows them again. Never kept: it is clear again after every Save, so each switch is confirmed on its own.")
    boolean switchChartStorage,

    @FormCategory(PERMISSIONS)
    @Label("Admin Role")
    @FormField(FormFieldType.TEXT)
    @DefaultValue("Administrator")
    @Description("Users with this role manage every saved chart and every note.")
    String adminRole,

    @FormCategory(PERMISSIONS)
    @Label("Roles That May Save")
    @FormField(FormFieldType.TEXTAREA)
    @ListType(String.class)
    @Description("One role per line. Empty: every signed-in user. Anonymous sessions never save.")
    List<String> saveRoles,

    @FormCategory(PERMISSIONS)
    @Label("Roles That May Share")
    @FormField(FormFieldType.TEXTAREA)
    @ListType(String.class)
    @Description("One role per line. Empty: everyone who may save.")
    List<String> shareRoles,

    @FormCategory(TAGS)
    @Label("Allowed Historians")
    @FormField(FormFieldType.TEXTAREA)
    @ListType(String.class)
    @Description("Pens read history only from these historian providers, one per line. Empty: every historian.")
    List<String> historianProviders,

    @FormCategory(TAGS)
    @Label("Tag Browser Roots")
    @FormField(FormFieldType.TEXTAREA)
    @ListType(String.class)
    @Description("One tag path per line, such as [default]Plant. The tag browser starts here and pens must be "
        + "under one of them. Empty: every tag provider but [System].")
    List<String> browseRoots,

    @FormCategory(TAGS)
    @Label("Excluded Tag Paths")
    @FormField(FormFieldType.TEXTAREA)
    @ListType(String.class)
    @Description("One absolute tag path per line, such as [default]Plant/Diagnostics. Excludes each path and all "
        + "its descendants from browsing and pens, including inside a browse root.")
    List<String> excludedTagPaths,

    @FormCategory(TAGS)
    @Label("Hide Tags Without History")
    @FormField(FormFieldType.CHECKBOX)
    @Description("The tag browser and search leave out tags that store no history. Off: they are listed, marked "
        + "live, and chart live values only while the chart is open. Pens already on a chart stay. A chart's "
        + "hideTagsWithoutHistory prop, when true or false, overrides this for that chart.")
    boolean hideTagsWithoutHistory,

    @FormCategory(LIMITS)
    @Label("Maximum Pens")
    @FormField(FormFieldType.NUMBER)
    @Minimum("1")
    @Maximum("200")
    @Description("Most pens on one chart (1 to 200). Empty: 200.")
    Integer maxPens,

    @FormCategory(LIMITS)
    @Label("Maximum Range (days)")
    @FormField(FormFieldType.NUMBER)
    @Minimum("1")
    @Maximum("36600")
    @Description("The longest time range a chart may show or export (1 to 36,600 days). Empty: no limit.")
    Integer maxRangeDays,

    @FormCategory(OVERLAYS)
    @Label("Alarm Journal")
    @FormField(FormFieldType.SELECT)
    @Description("Alarms of the pens' tags from this journal can be shown over the chart. None: no alarm overlay.")
    String alarmJournal,

    @FormCategory(LIMITS)
    @Label("Maximum Export Points")
    @FormField(FormFieldType.NUMBER)
    @Minimum("1000")
    @Maximum("20000000")
    @Description("Most stored points in one CSV or Excel export (1,000 to 20,000,000). Empty: 20,000,000.")
    Integer maxExportPoints,

    @FormCategory(PERMISSIONS)
    @Label("Roles That May Add Notes")
    @FormField(FormFieldType.TEXTAREA)
    @ListType(String.class)
    @Description("Notes are annotations in the pens' historian, the same ones system.historian.storeAnnotations "
        + "writes. One role per line. Empty: everyone who may save. The admin role always may.")
    List<String> noteRoles,

    @FormCategory(DISPLAY)
    @Label("State Colours")
    @FormField(FormFieldType.TEXTAREA)
    @ListType(String.class)
    @Description("Colours of states in step lanes, for every chart of this configuration: one per line, a "
        + "state's value or label, then a colour, such as Cleaning = #2f6fb0. A chart can still set its own. "
        + "States not listed get an automatic colour.")
    List<String> stateColors,

    @FormCategory(SAVED_CHARTS)
    @Label("Chart Tags")
    @FormField(FormFieldType.TEXTAREA)
    @ListType(String.class)
    @Description("Tags offered for saved charts, one per line, such as Line 1 or Quality: listed first when a "
        + "chart is tagged and in the Charts tab's tag filter. At most 200 tags of at most 40 characters each, "
        + "without commas. A tag listed twice, in other letters or spacing, is offered once, as first written.")
    List<String> chartTags,

    @FormCategory(SAVED_CHARTS)
    @Label("Users May Create Tags")
    @FormField(FormFieldType.CHECKBOX)
    @DefaultValue("true")
    @Description("Users may tag charts with tags of their own besides the Chart Tags. Off: a chart carries only "
        + "the Chart Tags (and the tags it has already).")
    Boolean usersCreateTags
) {

    static final String SAVED_CHARTS = "Saved Charts";
    static final String PERMISSIONS = "Permissions";
    static final String TAGS = "Tags and Historians";
    static final String LIMITS = "Limits";
    static final String OVERLAYS = "Overlays";
    static final String DISPLAY = "Display";

    /** A state colour entry: a state's value or label, "=" (or ":"), then a #rgb or #rrggbb colour. */
    private static final java.util.regex.Pattern STATE_COLOR = java.util.regex.Pattern.compile("^\\s*(.+?)\\s*[=:]\\s*(#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6})\\s*$");

    /** Without state colours (configurations from before they existed). */
    public ChartConfiguration(String databaseConnection, String tablePrefix, String adminRole, List<String> saveRoles,
                              List<String> shareRoles, List<String> historianProviders, List<String> browseRoots,
                              Integer maxPens, Integer maxRangeDays, String alarmJournal, Integer maxExportPoints,
                              List<String> noteRoles) {
        this(databaseConnection, tablePrefix, adminRole, saveRoles, shareRoles, historianProviders, browseRoots,
            maxPens, maxRangeDays, alarmJournal, maxExportPoints, noteRoles, List.of());
    }

    /** As stored: no switch of chart storage confirmed. */
    public ChartConfiguration(String databaseConnection, String tablePrefix, String adminRole, List<String> saveRoles,
                              List<String> shareRoles, List<String> historianProviders, List<String> browseRoots,
                              Integer maxPens, Integer maxRangeDays, String alarmJournal, Integer maxExportPoints,
                              List<String> noteRoles, List<String> stateColors) {
        this(databaseConnection, tablePrefix, false, adminRole, saveRoles, shareRoles, historianProviders, browseRoots,
            List.of(), false, maxPens, maxRangeDays, alarmJournal, maxExportPoints, noteRoles, stateColors, List.of(), true);
    }

    /** These settings with Switch Chart Storage clear, as they are kept. */
    public ChartConfiguration settled() {
        return !switchChartStorage ? this : new ChartConfiguration(databaseConnection, tablePrefix, false, adminRole,
            saveRoles, shareRoles, historianProviders, browseRoots, excludedTagPaths, hideTagsWithoutHistory, maxPens,
            maxRangeDays, alarmJournal, maxExportPoints, noteRoles, stateColors, chartTags, usersCreateTags);
    }

    public static final ResourceType RESOURCE_TYPE =
        new ResourceType(PowerChartUltraModule.MODULE_ID, "configuration");

    /** Most pens a configuration may allow: as many as an empty Maximum Pens allows ({@link #UNSET_MAX_PENS}). */
    public static final int LIMIT_MAX_PENS = 200;
    /**
     * Most pens on one chart when Maximum Pens is empty: what a chart holds at most, so a request
     * made by hand never fans out into thousands of reads.
     */
    public static final int UNSET_MAX_PENS = 200;
    public static final int LIMIT_MAX_RANGE_DAYS = 36_600;
    public static final int LIMIT_MAX_EXPORT_POINTS = 20_000_000;

    public static final ChartConfiguration DEFAULT = new ChartConfiguration("", TablePrefix.DEFAULT,
        "Administrator", List.of(), List.of(), List.of(), List.of(), null, null, "", null, List.of(), List.of());

    /**
     * The resource type. Besides the handler it gives the platform what its own resource pages use:
     * the REST API with the field schema (route delegate), a "status" health check per
     * configuration (status delegate) and checks before a create, change, copy or rename is stored. The
     * checks are actions, not a {@code ResourceValidator}: a validator also runs when stored
     * resources are read, and would drop a configuration with a mistake instead of showing it as
     * faulted with the reason ({@link ConfigurationActions}, on every 8.3 release).
     */
    public static final ResourceTypeMeta<ChartConfiguration> META =
        ResourceTypeMeta.newBuilder(ChartConfiguration.class)
            .resourceType(RESOURCE_TYPE)
            .categoryName("PowerChart Ultra")
            .defaultConfig(DEFAULT)
            // The page edits a list as text, one entry per line; files and the API keep arrays.
            .buildGson(b -> b.registerTypeAdapter(new TypeToken<List<String>>() {}.getType(), new TextListAdapter())
                // (The page edits a limit as text too: empty is no limit.)
                .registerTypeAdapter(Integer.class, new LimitAdapter()))
            .buildRouteDelegate(r -> r.configSchema(ChartConfiguration.class)
                .openApiGroupName("PowerChart Ultra")
                .openApiTagName("PowerChart Ultra Configurations"))
            .withStatusDelegate(ConfigurationStatus.DELEGATE)
            .buildActionSet(ConfigurationActions::add)
            .build();

    /**
     * Missing values (a hand-edited file) fall back to defaults; lists never null; a limit left out
     * is no limit. An admin role left out reads as none (empty), not as the form's default
     * Administrator: no role then manages every chart.
     */
    public ChartConfiguration {
        databaseConnection = trim(databaseConnection);
        tablePrefix = tablePrefix == null || tablePrefix.isBlank() ? TablePrefix.DEFAULT : tablePrefix.trim();
        adminRole = trim(adminRole);
        saveRoles = clean(saveRoles);
        shareRoles = clean(shareRoles);
        historianProviders = clean(historianProviders);
        browseRoots = clean(browseRoots);
        excludedTagPaths = clean(excludedTagPaths);
        maxPens = clamp(maxPens, 1, LIMIT_MAX_PENS);
        maxRangeDays = clamp(maxRangeDays, 1, LIMIT_MAX_RANGE_DAYS);
        alarmJournal = trim(alarmJournal);
        maxExportPoints = clamp(maxExportPoints, 1000, LIMIT_MAX_EXPORT_POINTS);
        noteRoles = clean(noteRoles);
        stateColors = clean(stateColors);
        // (Cleaned as a chart's tags are, white space included, so an offered tag is always accepted; one per
        // tag as a chart's are told apart, ignoring case and white space, the first spelling kept; not cut at
        // 200 as the other lists: more is refused with why, validate.)
        java.util.Set<String> tagKeys = new java.util.HashSet<>();
        chartTags = chartTags == null ? List.of() : chartTags.stream().filter(Objects::nonNull)
            .map(ChartTags::squeeze).filter(v -> !v.isEmpty() && tagKeys.add(ChartTags.key(v))).toList();
        usersCreateTags = usersCreateTags == null || usersCreateTags;
    }

    /** Throws {@link IllegalArgumentException} for a value a person must correct. */
    public ChartConfiguration validate() {
        TablePrefix.require(tablePrefix);
        for (String root : browseRoots) {
            PathRules.parseRoot(root);
        }
        for (String path : excludedTagPaths) {
            PathRules.parseExcludedPath(path);
        }
        if (chartTags.size() > ChartTags.MAX_OFFERED) {
            throw new IllegalArgumentException("Chart Tags lists " + chartTags.size() + " tags: at most "
                + ChartTags.MAX_OFFERED + " can be offered.");
        }
        for (String tag : chartTags) {
            if (tag.length() > ChartTags.MAX_TAG) {
                throw new IllegalArgumentException("Chart tag \"" + tag + "\" is longer than " + ChartTags.MAX_TAG
                    + " characters.");
            }
            if (tag.indexOf(',') >= 0) {
                throw new IllegalArgumentException("Chart tag \"" + tag + "\" has a comma: a tag has none, since a "
                    + "comma separates tags where they are typed.");
            }
        }
        for (String entry : stateColors) {
            if (!STATE_COLOR.matcher(entry).matches()) {
                throw new IllegalArgumentException("State colour \"" + entry
                    + "\" is not a state and a colour, such as Cleaning = #2f6fb0.");
            }
        }
        return this;
    }

    public ChartPermissions permissions() {
        return new ChartPermissions(adminRole, saveRoles, shareRoles, noteRoles,
            new ChartTags.Policy(chartTags, usersCreateTags));
    }

    public PathRules pathRules() {
        return new PathRules(browseRoots, historianProviders, excludedTagPaths, hideTagsWithoutHistory);
    }

    /** The longest range in milliseconds; no limit: Long.MAX_VALUE. */
    public long maxRangeMillis() {
        return maxRangeDays == null ? Long.MAX_VALUE : maxRangeDays * 86_400_000L;
    }

    /** The most pens on one chart; with Maximum Pens empty, {@link #UNSET_MAX_PENS}. */
    public int penLimit() {
        return maxPens == null ? UNSET_MAX_PENS : maxPens;
    }

    /** What the history reads of a chart under this configuration may do. */
    public ReadAuthorization.Rules readRules() {
        return new ReadAuthorization.Rules(pathRules(), maxRangeMillis(), maxRangeDays, penLimit(), exportLimit());
    }

    /** The most points in one export; with Maximum Export Points empty, {@link #LIMIT_MAX_EXPORT_POINTS}. */
    public long exportLimit() {
        return maxExportPoints == null ? LIMIT_MAX_EXPORT_POINTS : maxExportPoints;
    }

    public boolean savesCharts() {
        return !databaseConnection.isEmpty();
    }

    private static String trim(String s) {
        return s == null ? "" : s.trim();
    }

    private static Integer clamp(Integer v, int min, int max) {
        return v == null ? null : Math.max(min, Math.min(max, v));
    }

    static List<String> clean(List<String> values) {
        if (values == null) {
            return List.of();
        }
        return values.stream().filter(Objects::nonNull).map(String::trim).filter(v -> !v.isEmpty())
            .distinct().limit(200).toList();
    }
}
