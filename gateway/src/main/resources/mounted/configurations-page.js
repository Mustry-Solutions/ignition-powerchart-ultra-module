/*
 * PowerChart Ultra configurations (Services > PowerChart Ultra) for the 8.3 and 2027 gateway web UI.
 *
 * Nothing here draws a list or a form itself: the page puts the platform's own resource
 * components from @inductiveautomation/ignition-gateway-lib on the configuration resource
 * type, the way IA's modules build their pages for resource types of their own (Alarm
 * Rosters, Historians):
 *
 *   ResourceModeDataGrid  the list, its row menu (Edit, Rename, Duplicate, Disable, Delete),
 *                         multi-select, the create wizard and the edit drawer, through the
 *                         platform's resource API (/data/api/v1/resources/...)
 *   GeneratedForm         the create and edit form, from the fields the gateway derives from
 *                         the annotations on ChartConfiguration (GET .../configuration-form)
 *
 * The status column reads each configuration's "status" health check, which the gateway
 * reports through the resource type's status delegate. Lists (roles, roots, colours) are
 * edited as text, one entry per line; the gateway reads either text or an array.
 *
 * Test Connection (row menu) posts to /data/powerchart-ultra/configurations/test with the
 * CSRF token from the app's Redux store (state.userSession.csrfToken).
 */
System.register(
  ["react", "react-redux", "@inductiveautomation/ignition-web-ui", "@inductiveautomation/ignition-gateway-lib",
    "@inductiveautomation/ignition-icons"],
  function (_export) {
    "use strict";
    var React, ReactRedux, ui, lib, icons;
    var TYPE = "com.mustrysolutions.powerchartultra/configuration";
    var API = "/data/powerchart-ultra";
    var LISTS = ["saveRoles", "shareRoles", "historianProviders", "browseRoots", "excludedTagPaths", "noteRoles", "stateColors", "chartTags"];
    var LIMITS = ["maxPens", "maxRangeDays", "maxExportPoints"];
    return {
      setters: [
        function (m) { React = m.default || m; },
        function (m) { ReactRedux = m; },
        function (m) { ui = m; },
        function (m) { lib = m; },
        function (m) { icons = m; }
      ],
      execute: function () {
        var h = React.createElement;
        /**
         * The create wizard's starting values with each limit as text, empty: no limit. The form
         * schema refuses a null limit; the 2027 wizard checks its starting values against it, so
         * with the gateway's null limits Create stayed disabled.
         */
        function withEmptyLimits(defaults) {
          var config = Object.assign({}, defaults && defaults.config);
          LIMITS.forEach(function (k) {
            if (config[k] === null || config[k] === undefined) { config[k] = ""; }
          });
          return Object.assign({}, defaults, { config: config });
        }

        /** A configuration as the form edits it: each list as text, one entry per line, Switch Chart Storage clear. */
        function asFormValues(values) {
          if (!values || !values.config) { return values; }
          var config = Object.assign({}, values.config, { switchChartStorage: false });
          LISTS.forEach(function (k) {
            if (Array.isArray(config[k])) { config[k] = config[k].join("\n"); }
          });
          // (A configuration from before tags lets users make their own, as the gateway reads it.)
          if (typeof config.usersCreateTags !== "boolean") { config.usersCreateTags = true; }
          // (A limit as text: empty is no limit.)
          LIMITS.forEach(function (k) {
            if (typeof config[k] === "number") { config[k] = String(config[k]); }
            else if (config[k] === null || config[k] === undefined) { config[k] = ""; }
          });
          return Object.assign({}, values, { config: config });
        }

        /** Where a configuration keeps its charts, as the gateway compares it (blank: none). */
        function storageOf(db, prefix) {
          db = String(db || "").trim().toLowerCase();
          return db ? db + "|" + String(prefix || "").trim().toLowerCase() : "";
        }

        /**
         * In the edit drawer, as soon as the database connection or table prefix differs from the
         * stored one on a configuration with saved charts: what Save Changes will do, before it is
         * pressed, and how to confirm it (the gateway refuses a Save without Switch Chart Storage
         * ticked; the platform can only show that refusal as an error toast over this drawer, so it
         * is one line that points here).
         */
        function StorageWarning(props) {
          var ctx = props.context;
          var v = React.useState(function () { return ctx ? ctx.getValues() : null; }); var values = v[0], setValues = v[1];
          var st = React.useState(null); var stored = st[0], setStored = st[1];
          React.useEffect(function () {
            if (!ctx || typeof ctx.watch !== "function") { return undefined; }
            var sub = ctx.watch(function (all) { setValues(Object.assign({}, all, { config: Object.assign({}, all && all.config) })); });
            return function () { if (sub && sub.unsubscribe) { sub.unsubscribe(); } };
          }, [ctx]);
          var name = values && values.name;
          React.useEffect(function () {
            if (!name) { return undefined; }
            var live = true;
            fetch("/data/api/v1/resources/list/" + TYPE, { credentials: "same-origin", headers: { Accept: "application/json" } })
              .then(function (r) { return r.ok ? r.json() : null; })
              .then(function (j) {
                var item = j && (j.items || []).filter(function (i) { return i.name === name; })[0];
                var r = item && statusOf(item);
                if (live && item) {
                  setStored({ db: item.config.databaseConnection || "", prefix: item.config.tablePrefix || "",
                    charts: r && r.details && typeof r.details.charts === "number" ? r.details.charts : 0 });
                }
              })
              .catch(function () { /* no warning ahead: the gateway still asks on Save */ });
            return function () { live = false; };
          }, [name]);
          var config = (values && values.config) || {};
          if (!stored || stored.charts <= 0 || !stored.db
              || storageOf(stored.db, stored.prefix) === storageOf(config.databaseConnection, config.tablePrefix)) {
            return null;
          }
          var n = stored.charts;
          var charts = n === 1 ? "1 saved chart" : n.toLocaleString("en") + " saved charts";
          var them = n === 1 ? "it" : "them";
          return h("div", { style: { margin: "0 0 16px" }, "data-testid": "pcu-storage-warning" },
            h(ui.Alert, { id: "pcu-storage-warning", state: ui.AlertStates.WARNING, embedded: false, isDismissible: false,
              title: "Saving switches this configuration to other tables",
              description: "Its " + charts + (n === 1 ? " stays" : " stay") + " in the " + stored.prefix + " tables on database " + stored.db
                + " and would stop showing (changing back shows " + them + " again). To switch, tick Switch Chart "
                + "Storage (Saved Charts) and press Save Changes; without it, Save Changes stores nothing." }));
        }

        function statusOf(row) {
          var r = row.healthchecks && row.healthchecks.status && row.healthchecks.status.result;
          return r || null;
        }

        var COLUMNS = [{
          header: "NAME",
          fieldName: "name",
          cell: function (p) {
            var v = p.row.originalValue;
            // (As the platform's lists: with the description column hidden, it shows on hover.)
            if ("description" in p.column.hiddenColumns && (v.description || "").length > 0 && !p.collection) {
              return h(ui.InfoTooltipCell, { value: v.name, tooltipContent: v.description,
                tooltipProps: { size: ui.TooltipSize.LARGE } });
            }
            return v.name;
          }
        }, {
          header: "DESCRIPTION",
          fieldName: "description",
          // (The grid's cells break anywhere, which splits words in a sentence: this one wraps between words.)
          cell: function (p) {
            return h("span", { style: { wordBreak: "normal", overflowWrap: "anywhere" } }, p.row.originalValue.description || "");
          }
        }, {
          header: "DATABASE",
          fieldName: "config.databaseConnection",
          setCellValue: function (row) { return row.config.databaseConnection || "None"; }
        }, {
          header: "TABLE PREFIX",
          fieldName: "config.tablePrefix",
          setCellValue: function (row) { return row.config.databaseConnection ? row.config.tablePrefix : ""; }
        }, {
          header: "SAVED CHARTS",
          fieldName: "savedCharts",
          sortable: false,
          setCellValue: function (row) {
            var r = statusOf(row);
            var n = r && r.details ? r.details.charts : undefined;
            return n === undefined || n === null ? "" : String(n);
          }
        }, {
          header: "STATUS",
          fieldName: "status",
          sortable: false,
          cell: function (p) {
            var v = p.row.originalValue;
            var r = statusOf(v);
            if (!v.enabled) {
              return h(lib.EnhancedStatusBadgeCell, { status: "default", customLabel: "DISABLED",
                showTooltip: true, tooltipContent: "Disabled: charts that name it show why they cannot load." });
            }
            if (!r) {
              return h(lib.EnhancedStatusBadgeCell, { status: "default", customLabel: "UNKNOWN" });
            }
            if (!r.healthy) {
              // (Click the badge for the reason, as on the platform's connection pages.)
              return h(lib.EnhancedStatusBadgeCell, { status: "error", customLabel: "FAULTED",
                errorDescription: r.message, errorMessage: [r.message] });
            }
            if (r.details && r.details.savesCharts === false) {
              return h(lib.EnhancedStatusBadgeCell, { status: "warning", customLabel: "NO DATABASE",
                showTooltip: true, tooltipContent: r.message });
            }
            return h(lib.EnhancedStatusBadgeCell, { status: "success", customLabel: "RUNNING",
              showTooltip: !!r.message, tooltipContent: r.message });
          }
        }];

        var BLANK_STATE = {
          label: "No PowerChart Ultra Configurations",
          content: "A configuration sets where PowerChart Ultra stores saved charts, who may save, share and add "
            + "notes, which tags and historians pens may use, and the limits per chart. The chart component's "
            + "configuration prop names one; create one named default so charts can start."
        };

        /** On a phone the list starts with fewer columns (the column menu shows them again). */
        var NARROW_HIDDEN = ["description", "config.tablePrefix", "savedCharts"];

        function ConfigurationsPage() {
          var store = ReactRedux.useStore();
          var hidden = React.useState(function () {
            return window.matchMedia && window.matchMedia("(max-width: 700px)").matches ? NARROW_HIDDEN : [];
          })[0];
          var toasts = ui.useToastNotifications();
          var f = React.useState(null); var form = f[0], setForm = f[1];
          var e = React.useState(null); var loadError = e[0], setLoadError = e[1];

          React.useEffect(function () {
            var live = true;
            fetch(API + "/configuration-form", { credentials: "same-origin", headers: { Accept: "application/json" } })
              .then(function (r) {
                if (!r.ok) { throw new Error("The gateway answered " + r.status + "."); }
                return r.json();
              })
              .then(function (j) { if (live) { setForm(j); } })
              .catch(function (ex) { if (live) { setLoadError(ex.message); } });
            return function () { live = false; };
          }, []);

          var formDefaults = React.useMemo(function () {
            return form ? withEmptyLimits(form.defaults) : null;
          }, [form]);

          // (A field marked editOnly, Switch Chart Storage, is for the edit drawer only.)
          var CreateForm = React.useCallback(function (props) {
            return h(lib.GeneratedForm, Object.assign({}, props, {
              formConfig: { fields: form ? form.fields.filter(function (f) { return !f.editOnly; }) : [] },
              advancedGroups: form ? form.advancedGroups : []
            }));
          }, [form]);

          var EditFields = React.useCallback(function (props) {
            return h(lib.GeneratedForm, Object.assign({}, props, {
              formConfig: { fields: form ? form.fields : [] },
              advancedGroups: form ? form.advancedGroups : []
            }));
          }, [form]);

          // The edit drawer fills its form with the stored configuration (fetched again when it
          // opens): once that has arrived, the lists become text, as the unchanged state, and
          // Switch Chart Storage is clear (it confirms one Save only; the gateway clears it too).
          var EditForm = React.useCallback(function (props) {
            var ctx = props.context;
            React.useEffect(function () {
              if (!ctx) { return; }
              var values = ctx.getValues();
              var config = values && values.config;
              if (config && (LISTS.some(function (k) { return Array.isArray(config[k]); })
                  || LIMITS.some(function (k) { return typeof config[k] === "number" || config[k] === null; }))) {
                ctx.reset(asFormValues(values));
              }
            });
            return h(React.Fragment, null,
              h(StorageWarning, { context: ctx }),
              h(EditFields, Object.assign({}, props, { defaultValues: asFormValues(props.defaultValues) })));
          }, [EditFields]);

          var showMore = React.useMemo(function () {
            return [{
              text: "Test Connection",
              icon: function () { return h(icons.Connected, { width: 24, height: 24 }); },
              onClick: function (row) {
                var token = store.getState().userSession.csrfToken;
                fetch(API + "/configurations/test", {
                  method: "POST", credentials: "same-origin",
                  headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
                  body: JSON.stringify({ name: row.name })
                }).then(function (r) { return r.json(); }).then(function (j) {
                  if (j.ok) { toasts.notifySuccess(j.message, true); } else { toasts.notifyError(j.message || j.error, true); }
                }).catch(function (ex) { toasts.notifyError(ex.message, true); });
              }
            }];
          }, [store, toasts]);

          var body;
          if (loadError) {
            body = h(ui.Alert, { id: "pcu-form-error", state: ui.AlertStates.ERROR, embedded: false, isDismissible: false,
              title: "The configuration form could not be loaded", description: loadError });
          } else if (!form) {
            body = h(ui.Loading, { isLoading: true }, null);
          } else {
            body = h(lib.ResourceModeDataGrid, {
              id: "powerchart-ultra-configurations-data-grid",
              resourceType: TYPE,
              itemName: "Configuration",
              sectionHeader: "Configurations",
              columnDefs: COLUMNS,
              CreateForm: CreateForm,
              EditForm: EditForm,
              formDefaults: formDefaults,
              showMore: showMore,
              blankStateConfig: BLANK_STATE,
              defaultHiddenColumns: hidden,
              rowSelect: true
            });
          }
          return h(React.Fragment, null,
            h(ui.PageHeader, { pageTitle: "PowerChart Ultra" }),
            h(lib.Content, null, body));
        }

        _export("ConfigurationsPage", ConfigurationsPage);
      }
    };
  }
);
