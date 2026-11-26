package com.mustrysolutions.powerchartultra.gateway.config;

import java.util.List;
import java.util.Objects;
import java.util.regex.Pattern;

import com.inductiveautomation.ignition.common.resourcecollection.ResourceType;
import com.inductiveautomation.ignition.gateway.config.ResourceTypeMeta;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartPermissions;
import com.mustrysolutions.powerchartultra.gateway.charts.TablePrefix;
import com.mustrysolutions.powerchartultra.gateway.history.PathRules;

/**
 * A named PowerChart Ultra configuration, a gateway config resource stored at
 * {@code data/config/resources/core/com.mustrysolutions.powerchartultra/configuration/<name>/config.json}.
 * The component's {@code configuration} prop names one.
 *
 * @param databaseConnection Ignition database connection for saved charts; blank: charts cannot be saved
 * @param tablePrefix put in front of every table name (letters, digits, underscores)
 * @param adminRole users with this role manage every chart
 * @param saveRoles roles that may save charts; empty: every signed-in user
 * @param shareRoles roles that may share charts; empty: everyone who may save
 * @param historianProviders historian providers pens may read from; empty: all
 * @param browseRoots tag paths the browser starts at and pens must be under, such as [default]Plant; empty: every tag provider
 * @param maxPens most pens on one chart
 * @param maxRangeDays longest time range, in days
 * @param alarmJournal alarm journal for the alarm overlay; blank: no alarm overlay
 * @param maxExportPoints most points in one export
 * @param noteRoles roles that may add, change and remove notes (historian annotations); empty: everyone who may save
 * @param stateColors colours of step-lane states for every chart of this configuration, one per entry as
 *     {@code "Cleaning = #2f6fb0"} (a state's value or label, then a #rrggbb colour); empty: automatic colours
 */
public record ChartConfiguration(
    String databaseConnection,
    String tablePrefix,
    String adminRole,
    List<String> saveRoles,
    List<String> shareRoles,
    List<String> historianProviders,
    List<String> browseRoots,
    Integer maxPens,
    Integer maxRangeDays,
    String alarmJournal,
    Integer maxExportPoints,
    List<String> noteRoles,
    List<String> stateColors
) {

    /** A state colour entry: a state's value or label, "=" (or ":"), then a #rgb or #rrggbb colour. */
    private static final Pattern STATE_COLOR = Pattern.compile("^\\s*(.+?)\\s*[=:]\\s*(#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6})\\s*$");

    /** Without state colours (configurations from before they existed). */
    public ChartConfiguration(String databaseConnection, String tablePrefix, String adminRole, List<String> saveRoles,
                              List<String> shareRoles, List<String> historianProviders, List<String> browseRoots,
                              Integer maxPens, Integer maxRangeDays, String alarmJournal, Integer maxExportPoints,
                              List<String> noteRoles) {
        this(databaseConnection, tablePrefix, adminRole, saveRoles, shareRoles, historianProviders, browseRoots,
            maxPens, maxRangeDays, alarmJournal, maxExportPoints, noteRoles, List.of());
    }

    public static final ResourceType RESOURCE_TYPE =
        new ResourceType(PowerChartUltraModule.MODULE_ID, "configuration");

    public static final int DEFAULT_MAX_PENS = 20;
    public static final int DEFAULT_MAX_RANGE_DAYS = 366;
    public static final int DEFAULT_MAX_EXPORT_POINTS = 2_000_000;
    public static final int LIMIT_MAX_PENS = 100;
    public static final int LIMIT_MAX_RANGE_DAYS = 36_600;
    public static final int LIMIT_MAX_EXPORT_POINTS = 20_000_000;

    public static final ChartConfiguration DEFAULT = new ChartConfiguration("", TablePrefix.DEFAULT,
        "Administrator", List.of(), List.of(), List.of(), List.of(), DEFAULT_MAX_PENS, DEFAULT_MAX_RANGE_DAYS,
        "", DEFAULT_MAX_EXPORT_POINTS, List.of(), List.of());

    public static final ResourceTypeMeta<ChartConfiguration> META =
        ResourceTypeMeta.newBuilder(ChartConfiguration.class)
            .resourceType(RESOURCE_TYPE)
            .categoryName("PowerChart Ultra")
            .defaultConfig(DEFAULT)
            .build();

    /** Missing values (a hand-edited file) fall back to defaults; lists never null. */
    public ChartConfiguration {
        databaseConnection = trim(databaseConnection);
        tablePrefix = tablePrefix == null || tablePrefix.isBlank() ? TablePrefix.DEFAULT : tablePrefix.trim();
        adminRole = trim(adminRole);
        saveRoles = clean(saveRoles);
        shareRoles = clean(shareRoles);
        historianProviders = clean(historianProviders);
        browseRoots = clean(browseRoots);
        maxPens = clamp(maxPens, DEFAULT_MAX_PENS, 1, LIMIT_MAX_PENS);
        maxRangeDays = clamp(maxRangeDays, DEFAULT_MAX_RANGE_DAYS, 1, LIMIT_MAX_RANGE_DAYS);
        alarmJournal = trim(alarmJournal);
        maxExportPoints = clamp(maxExportPoints, DEFAULT_MAX_EXPORT_POINTS, 1000, LIMIT_MAX_EXPORT_POINTS);
        noteRoles = clean(noteRoles);
        stateColors = clean(stateColors);
    }

    /** Throws {@link IllegalArgumentException} for a value a person must correct. */
    public ChartConfiguration validate() {
        TablePrefix.require(tablePrefix);
        for (String root : browseRoots) {
            PathRules.parseRoot(root);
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
        return new ChartPermissions(adminRole, saveRoles, shareRoles, noteRoles);
    }

    public PathRules pathRules() {
        return new PathRules(browseRoots, historianProviders);
    }

    public long maxRangeMillis() {
        return maxRangeDays * 86_400_000L;
    }

    public boolean savesCharts() {
        return !databaseConnection.isEmpty();
    }

    private static String trim(String s) {
        return s == null ? "" : s.trim();
    }

    private static int clamp(Integer v, int dflt, int min, int max) {
        if (v == null) {
            return dflt;
        }
        return Math.max(min, Math.min(max, v));
    }

    static List<String> clean(List<String> values) {
        if (values == null) {
            return List.of();
        }
        return values.stream().filter(Objects::nonNull).map(String::trim).filter(v -> !v.isEmpty())
            .distinct().limit(200).toList();
    }
}
