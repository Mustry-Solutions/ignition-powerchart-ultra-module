/*
 * PowerChart Ultra configurations page (Platform > PowerChart Ultra > Configurations) for
 * the 8.3 gateway web UI. Hand-written SystemJS module, no build step, as in the Secrets
 * and Screen Census modules. Plain form elements; ui.PageHeader and ui.Alert from the
 * platform design system.
 *
 * GET  /data/powerchart-ultra/configurations
 * POST /data/powerchart-ultra/configurations/save | delete | test
 * A POST needs the CSRF token from the Redux store (state.userSession.csrfToken).
 */
System.register(
  ["react", "react-redux", "@inductiveautomation/ignition-web-ui"],
  function (_export) {
    "use strict";
    var React, ReactRedux, ui;
    var BASE = "/data/powerchart-ultra/configurations";
    var LABEL = { display: "block", fontWeight: 600, marginBottom: 4 };
    var HELP = { color: "#697077", fontSize: 12, margin: "4px 0 0" };
    var INPUT = { padding: "6px 8px", fontSize: 14, width: "100%", boxSizing: "border-box" };
    var AREA = Object.assign({}, INPUT, { fontFamily: "monospace", minHeight: 64 });
    var ROW = { marginBottom: 16 };
    var BTN = { padding: "6px 14px", fontSize: 14, marginRight: 8, cursor: "pointer" };

    function lines(text) {
      return String(text || "").split("\n").map(function (l) { return l.trim(); })
        .filter(function (l) { return l !== ""; });
    }

    function blank() {
      return { originalName: "", name: "default", enabled: true, description: "", databaseConnection: "",
        tablePrefix: "pcu_", adminRole: "Administrator", saveRoles: "", shareRoles: "", historianProviders: [],
        browseRoots: "", maxPens: "20", maxRangeDays: "366", alarmJournal: "", maxExportPoints: "2000000" };
    }

    function toForm(item) {
      var c = item.config;
      return { originalName: item.name, name: item.name, enabled: item.enabled, description: item.description || "",
        databaseConnection: c.databaseConnection, tablePrefix: c.tablePrefix, adminRole: c.adminRole,
        saveRoles: c.saveRoles.join("\n"), shareRoles: c.shareRoles.join("\n"),
        historianProviders: c.historianProviders.slice(), browseRoots: c.browseRoots.join("\n"),
        maxPens: String(c.maxPens), maxRangeDays: String(c.maxRangeDays), alarmJournal: c.alarmJournal,
        maxExportPoints: String(c.maxExportPoints) };
    }

    return {
      setters: [
        function (m) { React = m.default || m; },
        function (m) { ReactRedux = (m.default && m.default.useStore) ? m.default : m; },
        function (m) { ui = m; }
      ],
      execute: function () {
        var h = React.createElement;

        function post(store, path, body) {
          var state = store.getState();
          var token = state && state.userSession && state.userSession.csrfToken;
          var headers = { "Content-Type": "application/json" };
          if (token) { headers["X-CSRF-Token"] = token; }
          return fetch(BASE + path, { method: "POST", credentials: "same-origin", headers: headers,
            body: JSON.stringify(body) })
            .then(function (r) {
              return r.json().catch(function () { return {}; }).then(function (j) {
                if (!r.ok) { throw new Error(j.error || "HTTP " + r.status); }
                return j;
              });
            });
        }

        function field(label, help, input) {
          return h("div", { style: ROW },
            h("label", { style: LABEL }, label), input,
            help ? h("p", { style: HELP }, help) : null);
        }

        function ConfigurationsPage() {
          var store = ReactRedux.useStore();
          var d = React.useState(null); var data = d[0], setData = d[1];
          var f = React.useState(null); var form = f[0], setForm = f[1];
          var e = React.useState(null); var error = e[0], setError = e[1];
          var m = React.useState(null); var message = m[0], setMessage = m[1];
          var t = React.useState({}); var tests = t[0], setTests = t[1];
          var b = React.useState(false); var busy = b[0], setBusy = b[1];

          var load = function () {
            return fetch(BASE, { credentials: "same-origin" })
              .then(function (r) { if (!r.ok) { throw new Error("HTTP " + r.status); } return r.json(); })
              .then(function (j) { setData(j); })
              .catch(function (ex) { setError("Cannot load the configurations: " + ex.message); });
          };
          React.useEffect(function () { load(); }, []);

          var set = function (key, value) {
            var next = Object.assign({}, form); next[key] = value; setForm(next); setMessage(null); setError(null);
          };

          var save = function () {
            setBusy(true);
            setError(null);
            post(store, "/save", {
              originalName: form.originalName, name: form.name.trim(), enabled: form.enabled,
              description: form.description,
              config: {
                databaseConnection: form.databaseConnection, tablePrefix: form.tablePrefix.trim(),
                adminRole: form.adminRole.trim(), saveRoles: lines(form.saveRoles), shareRoles: lines(form.shareRoles),
                historianProviders: form.historianProviders, browseRoots: lines(form.browseRoots),
                maxPens: form.maxPens, maxRangeDays: form.maxRangeDays, alarmJournal: form.alarmJournal,
                maxExportPoints: form.maxExportPoints
              }
            }).then(function (j) {
              setBusy(false);
              setForm(null);
              setMessage("Saved '" + j.name + "'. Charts use it at once; no restart needed.");
              return load();
            }).catch(function (ex) { setBusy(false); setError(ex.message); });
          };

          var remove = function (name) {
            if (!window.confirm("Delete configuration '" + name + "'? Saved charts stay in the database; " +
                "charts that use this configuration stop working until it exists again.")) { return; }
            post(store, "/delete", { name: name })
              .then(function () { setMessage("Deleted '" + name + "'."); return load(); })
              .catch(function (ex) { setError(ex.message); });
          };

          var test = function (name) {
            var next = Object.assign({}, tests); next[name] = { running: true }; setTests(next);
            post(store, "/test", { name: name })
              .then(function (j) { var n = Object.assign({}, tests); n[name] = j; setTests(n); load(); })
              .catch(function (ex) { var n = Object.assign({}, tests); n[name] = { ok: false, message: ex.message }; setTests(n); });
          };

          var header = h(ui.PageHeader, { pageTitle: "PowerChart Ultra", actionButtons: form ? [] : [{
            children: "Create configuration", onClick: function () { setForm(blank()); setMessage(null); setError(null); },
            "data-testid": "pcu-create"
          }] });

          var banner = h("div", null,
            error ? h("div", { style: { margin: "8px 0" } }, h(ui.Alert, { state: "error", isDismissible: false, title: error })) : null,
            message ? h("div", { style: { margin: "8px 0" } }, h(ui.Alert, { state: "success", isDismissible: false, title: message })) : null);

          if (!data) {
            return h("div", { style: { padding: 16 } }, header, banner, error ? null : h("p", null, "Loading…"));
          }

          if (form) {
            var connOptions = [h("option", { key: "", value: "" }, "(none: charts can be explored, not saved)")].concat(
              data.connections.map(function (n) { return h("option", { key: n, value: n }, n); }));
            if (form.databaseConnection && data.connections.indexOf(form.databaseConnection) < 0) {
              connOptions.push(h("option", { key: form.databaseConnection, value: form.databaseConnection },
                form.databaseConnection + " (missing)"));
            }
            var journalOptions = [h("option", { key: "", value: "" }, "(none: no alarm overlay)")].concat(
              data.journals.map(function (n) { return h("option", { key: n, value: n }, n); }));
            if (form.alarmJournal && data.journals.indexOf(form.alarmJournal) < 0) {
              journalOptions.push(h("option", { key: form.alarmJournal, value: form.alarmJournal }, form.alarmJournal + " (missing)"));
            }
            var historians = data.historians.concat(form.historianProviders.filter(function (x) {
              return data.historians.indexOf(x) < 0; }));
            return h("div", { style: { padding: 16, maxWidth: 820 } }, header, banner,
              h(ui.Card, { title: form.originalName ? "Edit '" + form.originalName + "'" : "New configuration" },
                h("div", { style: { padding: 8 } },
                  field("Name", "The component's configuration prop names this, such as default.",
                    h("input", { style: INPUT, value: form.name, "data-testid": "pcu-f-name",
                      onChange: function (ev) { set("name", ev.target.value); } })),
                  field("Enabled", null, h("label", null, h("input", { type: "checkbox", checked: form.enabled,
                    onChange: function (ev) { set("enabled", ev.target.checked); } }), " Charts may use this configuration")),
                  field("Description", null, h("input", { style: INPUT, value: form.description,
                    onChange: function (ev) { set("description", ev.target.value); } })),
                  field("Database connection", "Saved charts are stored here. Tables are created and extended automatically.",
                    h("select", { style: INPUT, value: form.databaseConnection, "data-testid": "pcu-f-db",
                      onChange: function (ev) { set("databaseConnection", ev.target.value); } }, connOptions)),
                  field("Table prefix", "Put in front of every table name, such as pcu_ for pcu_chart. Letters, digits and underscores; starts with a letter.",
                    h("input", { style: INPUT, value: form.tablePrefix, "data-testid": "pcu-f-prefix",
                      onChange: function (ev) { set("tablePrefix", ev.target.value); } })),
                  field("Admin role", "Users with this role manage every saved chart.",
                    h("input", { style: INPUT, value: form.adminRole, "data-testid": "pcu-f-admin",
                      onChange: function (ev) { set("adminRole", ev.target.value); } })),
                  field("Roles that may save", "One per line. Empty: every signed-in user. Anonymous sessions never save.",
                    h("textarea", { style: AREA, value: form.saveRoles, "data-testid": "pcu-f-save-roles",
                      onChange: function (ev) { set("saveRoles", ev.target.value); } })),
                  field("Roles that may share", "One per line. Empty: everyone who may save.",
                    h("textarea", { style: AREA, value: form.shareRoles, "data-testid": "pcu-f-share-roles",
                      onChange: function (ev) { set("shareRoles", ev.target.value); } })),
                  field("Allowed historians", "Pens read only from the ticked historians. None ticked: every historian.",
                    h("div", null, historians.length ? historians.map(function (hp) {
                      var on = form.historianProviders.indexOf(hp) >= 0;
                      return h("label", { key: hp, style: { display: "block" } }, h("input", { type: "checkbox", checked: on,
                        onChange: function () {
                          set("historianProviders", on ? form.historianProviders.filter(function (x) { return x !== hp; })
                            : form.historianProviders.concat([hp]));
                        } }), " " + hp);
                    }) : h("p", { style: HELP }, "No historians on this gateway."))),
                  field("Tag browser roots", "One tag path per line, such as [default]Plant. The browser starts here and pens must be under one of them. Empty: every tag provider (" + data.tagProviders.join(", ") + ").",
                    h("textarea", { style: AREA, value: form.browseRoots, "data-testid": "pcu-f-roots",
                      onChange: function (ev) { set("browseRoots", ev.target.value); } })),
                  h("div", { style: { display: "flex", gap: 16 } },
                    h("div", { style: { flex: 1 } }, field("Maximum pens", null, h("input", { style: INPUT, value: form.maxPens,
                      "data-testid": "pcu-f-max-pens", onChange: function (ev) { set("maxPens", ev.target.value); } }))),
                    h("div", { style: { flex: 1 } }, field("Maximum range (days)", null, h("input", { style: INPUT, value: form.maxRangeDays,
                      "data-testid": "pcu-f-max-range", onChange: function (ev) { set("maxRangeDays", ev.target.value); } }))),
                    h("div", { style: { flex: 1 } }, field("Maximum export points", null, h("input", { style: INPUT, value: form.maxExportPoints,
                      onChange: function (ev) { set("maxExportPoints", ev.target.value); } })))),
                  field("Alarm journal", "Alarms of the pens' tags from this journal can be shown over the chart.",
                    h("select", { style: INPUT, value: form.alarmJournal, "data-testid": "pcu-f-journal",
                      onChange: function (ev) { set("alarmJournal", ev.target.value); } }, journalOptions)),
                  h("div", null,
                    h("button", { type: "button", style: BTN, disabled: busy, onClick: save, "data-testid": "pcu-f-save" },
                      busy ? "Saving…" : "Save"),
                    h("button", { type: "button", style: BTN, onClick: function () { setForm(null); setError(null); } }, "Cancel")))));
          }

          var th = function (label) {
            return h("th", { style: { textAlign: "left", padding: "8px 12px", fontSize: 11, textTransform: "uppercase",
              letterSpacing: "0.05em", opacity: 0.65, borderBottom: "2px solid #ddd" } }, label);
          };
          var td = { padding: "8px 12px", verticalAlign: "top", borderBottom: "1px solid #eee" };
          var rows = data.items.map(function (it) {
            var c = it.config;
            var tr = tests[it.name];
            var status = !it.enabled ? "Disabled"
              : it.problem ? "Problem: " + it.problem
              : !c.databaseConnection ? "Running; saving off (no database)" : "Running";
            return h("tr", { key: it.name, "data-testid": "pcu-config-row", "data-name": it.name },
              h("td", { style: Object.assign({}, td, { fontWeight: 600 }) }, it.name,
                it.description ? h("div", { style: { fontWeight: 400, fontSize: 12, opacity: 0.7 } }, it.description) : null),
              h("td", { style: td }, c.databaseConnection || "(none)", h("div", { style: { fontSize: 12, opacity: 0.7 } },
                "tables " + c.tablePrefix + "chart")),
              h("td", { style: td }, "admin: " + (c.adminRole || "(none)"),
                h("div", { style: { fontSize: 12, opacity: 0.7 } }, "save: " + (c.saveRoles.join(", ") || "any signed-in user")),
                h("div", { style: { fontSize: 12, opacity: 0.7 } }, "share: " + (c.shareRoles.join(", ") || "anyone who may save"))),
              h("td", { style: td }, c.browseRoots.join(", ") || "all tags",
                h("div", { style: { fontSize: 12, opacity: 0.7 } }, (c.historianProviders.join(", ") || "all historians") +
                  " · " + c.maxPens + " pens · " + c.maxRangeDays + " days")),
              h("td", { style: Object.assign({}, td, { color: it.problem ? "#c94f4f" : "inherit" }) }, status,
                tr ? h("div", { style: { fontSize: 12, color: tr.running ? "inherit" : tr.ok ? "#3d9c6a" : "#c94f4f" },
                  "data-testid": "pcu-test-result" }, tr.running ? "Testing…" : tr.message) : null),
              h("td", { style: Object.assign({}, td, { whiteSpace: "nowrap" }) },
                h("button", { type: "button", style: BTN, "data-testid": "pcu-edit",
                  onClick: function () { setForm(toForm(it)); setMessage(null); setError(null); } }, "Edit"),
                h("button", { type: "button", style: BTN, "data-testid": "pcu-test", onClick: function () { test(it.name); } }, "Test"),
                h("button", { type: "button", style: BTN, "data-testid": "pcu-delete-config",
                  onClick: function () { remove(it.name); } }, "Delete")));
          });

          return h("div", { style: { padding: 16, maxWidth: 1200 } }, header, banner,
            h("p", { style: { opacity: 0.75, margin: "8px 0 16px" } },
              "Each configuration sets where a PowerChart Ultra stores saved charts, who may save and share, and which tags it may show. " +
              "The component's configuration prop names one; most gateways need only 'default'."),
            h(ui.Card, { title: "Configurations" },
              data.items.length === 0
                ? h("p", { style: { padding: 12, opacity: 0.75 } },
                    "No configurations yet. Create one named 'default' so charts can start.")
                : h("div", { style: { overflowX: "auto" } },
                    h("table", { style: { borderCollapse: "collapse", width: "100%", minWidth: 860 } },
                      h("thead", null, h("tr", null, th("Name"), th("Database"), th("Roles"), th("Tags and limits"),
                        th("Status"), th(""))),
                      h("tbody", null, rows)))));
        }

        _export("ConfigurationsPage", ConfigurationsPage);
      }
    };
  }
);
