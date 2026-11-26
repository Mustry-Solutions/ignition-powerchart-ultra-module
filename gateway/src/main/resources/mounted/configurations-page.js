/*
 * PowerChart Ultra configurations (Services > PowerChart Ultra) for the 8.3 gateway web UI.
 * Hand-written SystemJS module, no build step, as in the Secrets and Screen Census modules,
 * built from the platform's own design system so it reads like a native page:
 *
 *   /app/services/powerchart-ultra               the list: status cards, a filter, a table
 *   /app/services/powerchart-ultra/create        a new configuration
 *   /app/services/powerchart-ultra/edit/<name>   one configuration, in sections
 *
 * Each has its own URL (Back, bookmarks and links work), like the platform's pages. The
 * page is mounted on one splat route and routes the rest itself with the platform's
 * react-router.
 *
 * GET  /data/powerchart-ultra/configurations
 * POST /data/powerchart-ultra/configurations/save | delete | test
 * A POST needs the CSRF token from the Redux store (state.userSession.csrfToken).
 *
 * Design system props (learned empirically, the library ships minified): PageHeader
 * {pageTitle, actionButtons}, Card {title}, TextInput {value, onChange, placeholder},
 * SelectInput {value, values: [{label, value}], onChange}, Checkbox (uncontrolled:
 * {label, defaultValue, onChange}, remount with a key), Alert {state, title},
 * StatusBadge {type, customLabel}, useToasts().notify({type, title, message}).
 */
System.register(
  ["react", "react-redux", "react-router-dom", "@inductiveautomation/ignition-web-ui"],
  function (_export) {
    "use strict";
    var React, ReactRedux, Router, ui;
    var API = "/data/powerchart-ultra/configurations";
    var ROUTE = "/services/powerchart-ultra";
    var MUTED = "#697077";
    var BORDER = "#d5d8dc";
    var BLUE = "#0b6bb2";
    var RED = "#d32f2f";
    var SECTIONS = [
      { id: "general", title: "General" },
      { id: "charts", title: "Saved Charts" },
      { id: "access", title: "Permissions" },
      { id: "tags", title: "Tags and Historians" },
      { id: "limits", title: "Limits" },
      { id: "overlays", title: "Overlays" },
      { id: "display", title: "Display" }
    ];

    /** State colour lines: one per line, "Cleaning = #2f6fb0". (Commas are part of a state's name here.) */
    function colorLines(text) {
      return String(text || "").split(/\n/).map(function (l) { return l.trim(); }).filter(function (l) { return l !== ""; });
    }

    function lines(text) {
      return String(text || "").split(/[\n,]/).map(function (l) { return l.trim(); })
        .filter(function (l) { return l !== ""; });
    }

    function blank() {
      return { originalName: "", name: "", enabled: true, description: "", databaseConnection: "",
        tablePrefix: "pcu_", adminRole: "Administrator", saveRoles: "", shareRoles: "", noteRoles: "", stateColors: "",
        historianProviders: [], browseRoots: "", maxPens: "20", maxRangeDays: "366", alarmJournal: "",
        maxExportPoints: "2000000" };
    }

    function toForm(item) {
      var c = item.config;
      return { originalName: item.name, name: item.name, enabled: item.enabled, description: item.description || "",
        databaseConnection: c.databaseConnection, tablePrefix: c.tablePrefix, adminRole: c.adminRole,
        saveRoles: c.saveRoles.join("\n"), shareRoles: c.shareRoles.join("\n"),
        noteRoles: (c.noteRoles || []).join("\n"), stateColors: (c.stateColors || []).join("\n"),
        historianProviders: c.historianProviders.slice(), browseRoots: c.browseRoots.join("\n"),
        maxPens: String(c.maxPens), maxRangeDays: String(c.maxRangeDays), alarmJournal: c.alarmJournal,
        maxExportPoints: String(c.maxExportPoints) };
    }

    /** The field a gateway refusal is about, from its message. */
    function fieldOf(message) {
      var m = String(message || "").toLowerCase();
      if (m.indexOf("prefix") >= 0) { return "tablePrefix"; }
      if (m.indexOf("state colour") >= 0) { return "stateColors"; }
      if (m.indexOf("root") >= 0) { return "browseRoots"; }
      if (m.indexOf("database") >= 0 || m.indexOf("connection") >= 0) { return "databaseConnection"; }
      if (m.indexOf("name") >= 0) { return "name"; }
      return null;
    }

    function status(it) {
      if (!it.enabled) { return { type: "default", label: "DISABLED", text: "Disabled: charts that name it show why." }; }
      if (it.problem) { return { type: "error", label: "FAULTED", text: it.problem }; }
      if (!it.config.databaseConnection) {
        return { type: "warning", label: "RUNNING", text: "Running. No database: charts can be explored, not saved." };
      }
      return { type: "success", label: "RUNNING", text: "Running." };
    }

    return {
      setters: [
        function (m) { React = m.default || m; },
        function (m) { ReactRedux = (m.default && m.default.useStore) ? m.default : m; },
        function (m) { Router = m; },
        function (m) { ui = m; }
      ],
      execute: function () {
        var h = React.createElement;

        function post(store, path, body) {
          var state = store.getState();
          var token = state && state.userSession && state.userSession.csrfToken;
          var headers = { "Content-Type": "application/json" };
          if (token) { headers["X-CSRF-Token"] = token; }
          return fetch(API + path, { method: "POST", credentials: "same-origin", headers: headers,
            body: JSON.stringify(body) })
            .then(function (r) {
              return r.json().catch(function () { return {}; }).then(function (j) {
                if (!r.ok) { throw new Error(j.error || "HTTP " + r.status); }
                return j;
              });
            });
        }

        function useData() {
          var d = React.useState(null); var data = d[0], setData = d[1];
          var e = React.useState(null); var error = e[0], setError = e[1];
          var load = React.useCallback(function () {
            return fetch(API, { credentials: "same-origin" })
              .then(function (r) { if (!r.ok) { throw new Error("HTTP " + r.status); } return r.json(); })
              .then(function (j) { setData(j); setError(null); })
              .catch(function (ex) { setError("Cannot load the configurations: " + ex.message); });
          }, []);
          React.useEffect(function () { load(); }, [load]);
          return { data: data, error: error, reload: load };
        }

        // ----- small building blocks in the platform's look -----

        function Btn(props) {
          var primary = props.primary, danger = props.danger;
          var style = {
            display: "inline-flex", alignItems: "center", gap: 8, height: 36, padding: "0 14px", fontSize: 15,
            fontFamily: "inherit", borderRadius: 2, cursor: props.disabled ? "default" : "pointer",
            border: "1px solid " + (primary ? BLUE : danger ? RED : BLUE),
            background: primary ? BLUE : "#fff", color: primary ? "#fff" : danger ? RED : BLUE,
            opacity: props.disabled ? 0.45 : 1, whiteSpace: "nowrap"
          };
          return h("button", { type: "button", style: Object.assign(style, props.style || {}), disabled: props.disabled,
            onClick: props.onClick, "data-testid": props.testId, title: props.title }, props.children);
        }

        function Badge(props) {
          var s = props.status;
          return h("span", { title: s.text, "data-testid": "pcu-config-status" },
            h(ui.StatusBadge, { type: s.type, customLabel: s.label }));
        }

        function Field(props) {
          // The design system's inputs take no label: name them from the field's label, so a
          // screen reader (and a test) finds them by it.
          var ref = React.useRef(null);
          React.useEffect(function () {
            var el = ref.current && ref.current.querySelector("input:not([type=hidden]):not([aria-hidden=true]), textarea, [role=combobox]");
            // (Not a checkbox: in a group each one keeps its own label, such as a historian's name.)
            if (el && el.type !== "checkbox") { el.setAttribute("aria-label", props.label); }
          });
          return h("div", { style: { margin: "18px 0" }, "data-field": props.name, ref: ref },
            h("label", { style: { display: "block", fontSize: 14, fontWeight: 600, marginBottom: 6 } },
              props.label, props.required ? h("span", { style: { color: RED } }, " *") : null),
            props.children,
            props.error ? h("div", { role: "alert", style: { fontSize: 12, color: RED, marginTop: 5 } }, props.error) : null,
            props.help ? h("div", { style: { fontSize: 12, color: MUTED, marginTop: 5, lineHeight: 1.45 } }, props.help) : null);
        }

        function Area(props) {
          return h("textarea", { value: props.value, rows: props.rows || 3, placeholder: props.placeholder,
            "data-testid": props.testId, spellCheck: false,
            style: { width: "100%", boxSizing: "border-box", padding: "8px 10px", fontSize: 14, fontFamily: "inherit",
              border: "1px solid " + BORDER, borderRadius: 2, resize: "vertical" },
            onChange: function (ev) { props.onChange(ev.target.value); } });
        }

        function Input(props) {
          return h("div", { "data-testid": props.testId },
            h(ui.TextInput, { value: props.value, placeholder: props.placeholder, type: props.type,
              onChange: function (ev) { props.onChange(ev.target.value); } }));
        }

        // (The platform select shows "Select" for an empty value: "None" gets a value of its own.)
        var NONE = "__none__";
        function Select(props) {
          var values = props.options.map(function (o) { return { label: o.label, value: o.value === "" ? NONE : o.value }; });
          return h("div", { "data-testid": props.testId },
            h(ui.SelectInput, { value: props.value === "" ? NONE : props.value, values: values,
              onChange: function (ev) { props.onChange(ev.target.value === NONE ? "" : ev.target.value); } }));
        }

        function StatCard(props) {
          return h("div", { style: { flex: 1, minWidth: 200, border: "1px solid " + BORDER, borderRadius: 2,
              background: "#fff", padding: "20px 16px", minHeight: 120, boxSizing: "border-box" } },
            h("div", { style: { fontSize: 13, fontWeight: 700, letterSpacing: "0.02em" } }, props.title.toUpperCase()),
            h("div", { style: { textAlign: "center", fontSize: 44, fontWeight: 300, color: props.color, marginTop: 18 },
              "data-testid": props.testId }, props.value),
            props.note ? h("div", { style: { textAlign: "center", color: MUTED, fontSize: 13 } }, props.note) : null);
        }

        /** The window width, followed as it changes (a list turns into cards on a phone). */
        function useWidth() {
          var w = React.useState(window.innerWidth); var width = w[0], setWidth = w[1];
          React.useEffect(function () {
            var on = function () { setWidth(window.innerWidth); };
            window.addEventListener("resize", on);
            return function () { window.removeEventListener("resize", on); };
          }, []);
          return width;
        }

        function Modal(props) {
          // Focus goes into the dialog (to the element marked data-autofocus, else its first button)
          // and Tab stays in it; Escape is the dialog's cancel.
          var root = React.useRef(null);
          React.useEffect(function () {
            var el = root.current;
            if (!el) { return; }
            var first = el.querySelector("[data-autofocus]") || el.querySelector("button");
            if (first) { first.focus(); }
          }, []);
          var onKeyDown = function (e) {
            if (e.key === "Escape" && props.onClose) { e.preventDefault(); props.onClose(); return; }
            if (e.key !== "Tab") { return; }
            var items = Array.prototype.slice.call(root.current.querySelectorAll("button, input, select, textarea, a[href]"))
              .filter(function (x) { return !x.disabled; });
            if (!items.length) { return; }
            var i = items.indexOf(document.activeElement);
            if (e.shiftKey && i <= 0) { e.preventDefault(); items[items.length - 1].focus(); }
            else if (!e.shiftKey && i === items.length - 1) { e.preventDefault(); items[0].focus(); }
          };
          return h("div", { role: "dialog", "aria-modal": true, "aria-label": props.title, ref: root, onKeyDown: onKeyDown,
              style: { position: "fixed", inset: 0, background: "rgba(16,22,26,0.45)", display: "flex",
                alignItems: "center", justifyContent: "center", zIndex: 1300 } },
            h("div", { style: { background: "#fff", width: 520, maxWidth: "92vw", borderRadius: 2,
                boxShadow: "0 8px 32px rgba(0,0,0,0.25)" } },
              h("div", { style: { padding: "16px 20px", borderBottom: "1px solid " + BORDER, fontSize: 18, fontWeight: 600 } },
                props.title),
              h("div", { style: { padding: "16px 20px", fontSize: 14, lineHeight: 1.5 } }, props.children),
              h("div", { style: { padding: "12px 20px", borderTop: "1px solid " + BORDER, display: "flex",
                  justifyContent: "space-between" } }, props.footer)));
        }

        // ----- the list -----

        function RowMenu(props) {
          var o = React.useState(false); var open = o[0], setOpen = o[1];
          React.useEffect(function () {
            if (!open) { return undefined; }
            var close = function () { setOpen(false); };
            document.addEventListener("click", close);
            return function () { document.removeEventListener("click", close); };
          }, [open]);
          var item = function (label, onClick, testId, color) {
            return h("button", { type: "button", role: "menuitem", "data-testid": testId,
              style: { display: "block", width: "100%", textAlign: "left", padding: "8px 16px", border: 0,
                background: "transparent", fontSize: 14, cursor: "pointer", color: color || "inherit",
                fontFamily: "inherit" },
              onClick: function (ev) { ev.stopPropagation(); setOpen(false); onClick(); } }, label);
          };
          return h("div", { style: { position: "relative", display: "inline-block" } },
            h("button", { type: "button", "aria-label": "More actions for " + props.name, "aria-haspopup": "menu",
              "data-testid": "pcu-row-menu",
              style: { border: 0, background: "transparent", cursor: "pointer", fontSize: 20, color: BLUE,
                width: 32, height: 32, lineHeight: "20px" },
              onClick: function (ev) { ev.stopPropagation(); setOpen(!open); } }, "⋮"),
            open ? h("div", { role: "menu", style: { position: "absolute", right: 0, top: 32, zIndex: 20, minWidth: 180,
                background: "#fff", border: "1px solid " + BORDER, boxShadow: "0 4px 16px rgba(0,0,0,0.15)",
                padding: "4px 0" } },
              item("Edit", props.onEdit, "pcu-edit"),
              item("Test connection", props.onTest, "pcu-test"),
              item("Duplicate", props.onDuplicate, "pcu-duplicate"),
              item("Delete", props.onDelete, "pcu-delete-config", RED)) : null);
        }

        function ListPage(props) {
          var width = useWidth();
          var store = ReactRedux.useStore();
          var navigate = Router.useNavigate();
          var toasts = ui.useToasts();
          var res = useData();
          var f = React.useState(""); var filter = f[0], setFilter = f[1];
          var c = React.useState(null); var confirm = c[0], setConfirm = c[1];
          var t = React.useState({}); var tests = t[0], setTests = t[1];

          var header = h(ui.PageHeader, { pageTitle: "PowerChart Ultra Configurations" });
          // A phone: a one-line summary and a card per configuration instead of cards and a wide table.
          var narrow = width < 700;
          if (!res.data) {
            return h("div", null, header, h("div", { style: { padding: 24 } }, res.error
              ? h(ui.Alert, { state: "error", isDismissible: false, title: res.error }) : "Loading…"));
          }
          var items = res.data.items;
          var shown = items.filter(function (it) {
            var q = filter.trim().toLowerCase();
            return !q || (it.name + " " + (it.description || "") + " " + it.config.databaseConnection + " "
              + it.config.historianProviders.join(" ")).toLowerCase().indexOf(q) >= 0;
          });
          var running = items.filter(function (it) { return it.enabled && !it.problem; }).length;
          var faulted = items.filter(function (it) { return it.enabled && it.problem; }).length;
          var saving = items.filter(function (it) { return it.enabled && !it.problem && it.config.databaseConnection; }).length;

          var test = function (name) {
            var next = Object.assign({}, tests); next[name] = "running"; setTests(next);
            post(store, "/test", { name: name }).then(function (j) {
              toasts.notify({ type: j.ok ? "success" : "error", title: "Configuration '" + name + "'", message: j.message });
              var n = Object.assign({}, tests); delete n[name]; setTests(n); res.reload();
            }).catch(function (ex) {
              toasts.notify({ type: "error", title: "Configuration '" + name + "'", message: ex.message });
              var n = Object.assign({}, tests); delete n[name]; setTests(n);
            });
          };
          var remove = function (name) {
            post(store, "/delete", { name: name }).then(function () {
              setConfirm(null);
              toasts.notify({ type: "success", title: "Deleted '" + name + "'",
                message: "Saved charts stay in the database." });
              res.reload();
            }).catch(function (ex) { setConfirm(null); toasts.notify({ type: "error", title: "Not deleted", message: ex.message }); });
          };

          var th = function (label, width) {
            return h("th", { style: { textAlign: "left", padding: "10px 12px", fontSize: 13, fontWeight: 700,
              borderBottom: "1px solid #b9bfc5", width: width, whiteSpace: "nowrap" } }, label.toUpperCase());
          };
          var td = { padding: "10px 12px", verticalAlign: "top", borderBottom: "1px solid #e4e6e8", fontSize: 14 };
          var sub = function (text) { return h("div", { style: { fontSize: 12, color: MUTED, marginTop: 2 } }, text); };

          var rows = shown.map(function (it) {
            var cfg = it.config;
            var s = status(it);
            return h("tr", { key: it.name, "data-testid": "pcu-config-row", "data-name": it.name },
              h("td", { style: td },
                h(Router.Link, { to: ROUTE + "/edit/" + encodeURIComponent(it.name), "data-testid": "pcu-config-link",
                  style: { color: BLUE, fontWeight: 600, textDecoration: "none" } }, it.name),
                it.description ? sub(it.description) : null),
              h("td", { style: td }, cfg.databaseConnection || h("span", { style: { color: MUTED } }, "None"),
                cfg.databaseConnection ? sub("Tables " + cfg.tablePrefix + "*") : sub("Charts are not saved")),
              h("td", { style: td }, cfg.historianProviders.join(", ") || "All historians",
                sub(cfg.browseRoots.join(", ") || "Every tag provider")),
              h("td", { style: td }, cfg.adminRole || h("span", { style: { color: MUTED } }, "None"),
                sub("Save: " + (cfg.saveRoles.join(", ") || "any signed-in user"))),
              h("td", { style: td }, h(Badge, { status: s }), tests[it.name] ? sub("Testing…")
                : it.problem && it.enabled ? h("div", { style: { fontSize: 12, color: RED, marginTop: 4, maxWidth: 280 },
                  "data-testid": "pcu-test-result" }, it.problem) : null),
              h("td", { style: Object.assign({}, td, { textAlign: "right", width: 40 }) },
                h(RowMenu, { name: it.name,
                  onEdit: function () { navigate(ROUTE + "/edit/" + encodeURIComponent(it.name)); },
                  onTest: function () { test(it.name); },
                  onDuplicate: function () { navigate(ROUTE + "/create?from=" + encodeURIComponent(it.name)); },
                  onDelete: function () { setConfirm(it.name); } })));
          });

          return h("div", null, header,
            h("div", { style: { padding: "24px 24px 64px" } },
              res.error ? h("div", { style: { marginBottom: 16 } }, h(ui.Alert, { state: "error", isDismissible: false, title: res.error })) : null,
              h("p", { style: { margin: "0 0 20px", color: MUTED, fontSize: 14, maxWidth: 900, lineHeight: 1.5 } },
                "A configuration sets where a PowerChart Ultra stores its saved charts, who may save, share and add notes, "
                + "and which tags and historians it may show. The chart component's configuration prop names one. "
                + "Changes apply at once, without a restart."),
              narrow ? h("p", { style: { margin: "0 0 16px", fontSize: 14 }, "data-testid": "pcu-stat-running" },
                h("b", null, running + " / " + items.length), " running \u00b7 ",
                h("b", { style: { color: faulted ? RED : "inherit" } }, String(faulted)), " faulted \u00b7 ",
                h("b", null, String(saving)), " saving charts") : null,
              narrow ? null : h("h2", { style: { fontSize: 18, fontWeight: 600, margin: "0 0 12px" } }, "Status"),
              narrow ? null : h("div", { style: { display: "flex", gap: 16, flexWrap: "wrap", marginBottom: 28 } },
                h(StatCard, { title: "Running configurations", value: running + " / " + items.length, color: BLUE,
                  testId: "pcu-stat-running" }),
                h(StatCard, { title: "Faulted configurations", value: String(faulted), color: faulted ? RED : MUTED }),
                h(StatCard, { title: "Saving charts", value: String(saving), color: BLUE, note: "with a database connection" })),
              h("h2", { style: { fontSize: 18, fontWeight: 600, margin: "0 0 12px" } }, "Configurations"),
              h("div", { style: { display: "flex", alignItems: "center", gap: 12, padding: 8, background: "#f4f5f6",
                  border: "1px solid " + BORDER, borderBottom: 0 } },
                h("div", { style: narrow ? { flex: 1, minWidth: 0 } : { width: 300 } }, h(ui.TextInput, { value: filter, placeholder: "Filter configurations…",
                  onChange: function (ev) { setFilter(ev.target.value); } })),
                narrow ? null : h("div", { style: { flex: 1 } }),
                h(Btn, { primary: true, testId: "pcu-create", onClick: function () { navigate(ROUTE + "/create"); } },
                  narrow ? "Create" : "Create Configuration", h("span", { "aria-hidden": true, style: { fontSize: 20, lineHeight: "16px" } }, "+"))),
              h("div", { style: { border: "1px solid " + BORDER, borderTop: 0, background: "#fff", overflowX: "auto" } },
                items.length === 0
                  ? h("div", { style: { padding: 32, textAlign: "center", color: MUTED } },
                      h("div", { style: { fontSize: 16, color: "#21272a", marginBottom: 6 } }, "No configurations yet"),
                      "Create one named 'default' so charts can start.")
                  : narrow ? h("div", null, shown.map(function (it) {
                      var s = status(it);
                      return h("div", { key: it.name, "data-testid": "pcu-config-row", "data-name": it.name,
                          style: { display: "flex", alignItems: "flex-start", gap: 8, padding: "10px 12px", borderBottom: "1px solid #e4e6e8" } },
                        h("div", { style: { flex: 1, minWidth: 0 } },
                          h(Router.Link, { to: ROUTE + "/edit/" + encodeURIComponent(it.name), "data-testid": "pcu-config-link",
                            style: { color: BLUE, fontWeight: 600, textDecoration: "none" } }, it.name),
                          h("div", { style: { fontSize: 12, color: MUTED, marginTop: 2 } },
                            (it.config.databaseConnection || "No database") + " \u00b7 " + (it.config.historianProviders.join(", ") || "All historians")),
                          it.description ? h("div", { style: { fontSize: 12, color: MUTED } }, it.description) : null,
                          h("div", { style: { marginTop: 6 } }, h(Badge, { status: s }))),
                        h(RowMenu, { name: it.name,
                          onEdit: function () { navigate(ROUTE + "/edit/" + encodeURIComponent(it.name)); },
                          onTest: function () { test(it.name); },
                          onDuplicate: function () { navigate(ROUTE + "/create?from=" + encodeURIComponent(it.name)); },
                          onDelete: function () { setConfirm(it.name); } }));
                    }))
                  : h("table", { style: { borderCollapse: "collapse", width: "100%", minWidth: 900 } },
                      h("thead", null, h("tr", null, th("Name"), th("Database"), th("Historians and tags"),
                        th("Admin role"), th("Status"), th(""))),
                      h("tbody", null, rows))),
              h("div", { style: { fontSize: 13, marginTop: 10 } }, "Showing " + shown.length + " of " + items.length + " items")),
            confirm ? h(Modal, { title: "Delete configuration '" + confirm + "'?", onClose: function () { setConfirm(null); },
                footer: [h(Btn, { key: "c", onClick: function () { setConfirm(null); } }, "Cancel"),
                  h(Btn, { key: "d", primary: true, testId: "pcu-confirm-delete", style: { background: RED, borderColor: RED },
                    onClick: function () { remove(confirm); } }, "Delete")] },
              "Saved charts stay in the database. Charts that name this configuration show why they cannot load "
              + "until it exists again.") : null);
        }

        // ----- create and edit -----

        function EditPage(props) {
          var width = useWidth();
          var store = ReactRedux.useStore();
          var navigate = Router.useNavigate();
          var toasts = ui.useToasts();
          var res = useData();
          var name = props.name;
          var fromName = props.from;
          var f = React.useState(null); var form = f[0], setForm = f[1];
          var o = React.useState(null); var original = o[0], setOriginal = o[1];
          var b = React.useState(false); var busy = b[0], setBusy = b[1];
          var e = React.useState(null); var error = e[0], setError = e[1];
          var g = React.useState(0); var gen = g[0], setGen = g[1];
          // Field errors show once a field was changed or Save was pressed, not on an empty form.
          var t = React.useState({}); var touched = t[0], setTouched = t[1];
          var sa = React.useState(false); var attempted = sa[0], setAttempted = sa[1];
          var mv = React.useState(null); var move = mv[0], setMove = mv[1];
          // Where the user was going when asked about unsaved changes: a route, or "back" (the browser's Back).
          var lv = React.useState(null); var leaving = lv[0], setLeaving = lv[1];
          // Unsaved changes are guarded however the page is left: Cancel, the breadcrumb, a link in the
          // gateway's menu, the browser's Back, a reload or closing the tab.
          var dirtyRef = React.useRef(false);
          var guardRef = React.useRef(false);
          React.useEffect(function () {
            var warn = function (e) { if (dirtyRef.current) { e.preventDefault(); e.returnValue = ""; } };
            // A link anywhere on the page (the gateway's menu too): asked first while there are changes.
            var click = function (e) {
              if (!dirtyRef.current || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) { return; }
              var a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
              if (!a || a.target === "_blank" || a.origin !== window.location.origin) { return; }
              // (A link within this page, such as a category, leaves nothing.)
              if (a.pathname === window.location.pathname && a.hash) { return; }
              e.preventDefault(); e.stopPropagation();
              setLeaving(a.pathname.indexOf("/app/") === 0 ? a.pathname.slice(4) + a.search : ROUTE);
            };
            // Back: an extra history entry for this page catches it; the dialog then asks.
            var pop = function () {
              if (!dirtyRef.current) { return; }
              window.history.pushState(window.history.state, "", window.location.href);
              setLeaving("back");
            };
            window.addEventListener("beforeunload", warn);
            document.addEventListener("click", click, true);
            window.addEventListener("popstate", pop);
            return function () {
              window.removeEventListener("beforeunload", warn);
              document.removeEventListener("click", click, true);
              window.removeEventListener("popstate", pop);
            };
          }, []);
          React.useEffect(function () {
            if (dirtyRef.current && !guardRef.current) {
              guardRef.current = true;
              window.history.pushState(window.history.state, "", window.location.href);
            }
          });

          React.useEffect(function () {
            if (!res.data || form) { return; }
            var base;
            if (name) {
              var it = res.data.items.filter(function (x) { return x.name === name; })[0];
              if (!it) { return; }
              base = toForm(it);
            } else if (fromName) {
              var src = res.data.items.filter(function (x) { return x.name === fromName; })[0];
              base = src ? Object.assign(toForm(src), { originalName: "", name: fromName + "-copy",
                tablePrefix: src.config.tablePrefix.replace(/_?$/, "") + "2_" }) : blank();
            } else {
              base = blank();
              if (res.data.items.length === 0) { base.name = "default"; }
            }
            setForm(base);
            setOriginal(JSON.stringify(base));
            setGen(gen + 1);
          }, [res.data, name, fromName]);

          var title = name ? "Edit Configuration" : "Create Configuration";
          var crumbs = h("div", { style: { fontSize: 14, margin: "0 0 16px" } },
            h(Router.Link, { to: ROUTE, style: { color: BLUE, textDecoration: "none" }, "data-testid": "pcu-back-to-list",
                onClick: function (e) { if (dirtyRef.current) { e.preventDefault(); setLeaving(ROUTE); } } },
              "PowerChart Ultra Configurations"),
            h("span", { style: { color: MUTED, margin: "0 8px" } }, "/"),
            h("span", null, name || "New configuration"));
          var header = h(ui.PageHeader, { pageTitle: name ? title + ": " + name : title });

          if (!res.data) {
            return h("div", null, header, h("div", { style: { padding: 24 } }, res.error
              ? h(ui.Alert, { state: "error", isDismissible: false, title: res.error }) : "Loading…"));
          }
          if (name && !form && !res.data.items.some(function (x) { return x.name === name; })) {
            return h("div", null, header, h("div", { style: { padding: 24 } }, crumbs,
              h(ui.Alert, { state: "error", isDismissible: false, title: "There is no configuration named '" + name + "'." })));
          }
          if (!form) { return h("div", null, header); }

          var dirty = JSON.stringify(form) !== original;
          dirtyRef.current = dirty;
          var set = function (key, value) {
            var next = Object.assign({}, form); next[key] = value; setForm(next); setError(null);
            if (!touched[key]) { var tt = Object.assign({}, touched); tt[key] = true; setTouched(tt); }
          };
          // A field's own error once it was changed or Save was pressed; the gateway's refusal always.
          // (A prefix clash is shown at once, also on a fresh form: it is never the user's typing in progress.)
          var shown = function (key, err) { return err && (touched[key] || attempted || serverField === key || (key === "tablePrefix" && clash)) ? err : null; };
          var leave = function () {
            if (dirty) { setLeaving(ROUTE); return; }
            navigate(ROUTE);
          };
          var save = function (confirmed) {
            if (invalid) {
              // Show what is wrong: the first marked field, and why nothing was saved.
              setAttempted(true);
              window.setTimeout(function () {
                var bad = document.querySelector("[data-field] [role=alert]");
                var field = bad && bad.closest("[data-field]");
                if (field) {
                  field.scrollIntoView({ behavior: "smooth", block: "center" });
                  var input = field.querySelector("input:not([type=hidden]):not([aria-hidden=true]), textarea, [role=combobox]");
                  if (input) { input.focus({ preventScroll: true }); }
                }
              }, 50);
              return;
            }
            // Other tables (another prefix or database): the charts saved so far stay in the old
            // ones and no longer show. Asked once, before saving.
            var orig = original ? JSON.parse(original) : null;
            if (name && orig && confirmed !== true && orig.databaseConnection
                && (orig.tablePrefix.trim() !== form.tablePrefix.trim() || orig.databaseConnection !== form.databaseConnection)) {
              setMove({ from: orig.databaseConnection + " / " + orig.tablePrefix.trim() + "*",
                to: (form.databaseConnection || "no database") + (form.databaseConnection ? " / " + form.tablePrefix.trim() + "*" : "") });
              return;
            }
            setMove(null);
            setBusy(true);
            setError(null);
            post(store, "/save", {
              originalName: form.originalName, name: form.name.trim(), enabled: form.enabled,
              description: form.description,
              config: {
                databaseConnection: form.databaseConnection, tablePrefix: form.tablePrefix.trim(),
                adminRole: form.adminRole.trim(), saveRoles: lines(form.saveRoles), shareRoles: lines(form.shareRoles),
                noteRoles: lines(form.noteRoles), stateColors: colorLines(form.stateColors),
                historianProviders: form.historianProviders, browseRoots: lines(form.browseRoots),
                maxPens: form.maxPens, maxRangeDays: form.maxRangeDays, alarmJournal: form.alarmJournal,
                maxExportPoints: form.maxExportPoints
              }
            }).then(function (j) {
              setBusy(false);
              toasts.notify({ type: "success", title: (name ? "Saved '" : "Created '") + j.name + "'",
                message: "Charts use it at once; no restart needed." });
              navigate(ROUTE);
            }).catch(function (ex) {
              setBusy(false);
              setError(ex.message);
              // Show the field the gateway refused, with the reason under it.
              var field = fieldOf(ex.message);
              window.setTimeout(function () {
                var el = document.querySelector(field ? "[data-field=" + field + "]" : "[data-testid=pcu-form-error]");
                if (el) {
                  el.scrollIntoView({ behavior: "smooth", block: "center" });
                  var input = el.querySelector("input:not([type=hidden]):not([aria-hidden=true]), textarea, [role=combobox]");
                  if (input) { input.focus({ preventScroll: true }); }
                }
              }, 50);
            });
          };

          var data = res.data;
          var withMissing = function (list, value, none) {
            var opts = [{ label: none, value: "" }].concat(list.map(function (n) { return { label: n, value: n }; }));
            if (value && list.indexOf(value) < 0) { opts.push({ label: value + " (missing)", value: value }); }
            return opts;
          };
          var historians = data.historians.concat(form.historianProviders.filter(function (x) {
            return data.historians.indexOf(x) < 0; }));
          var nameError = form.name.trim() === "" ? "A configuration needs a name."
            : (!name && res.data.items.some(function (x) { return x.name === form.name.trim(); }))
              ? "There is already a configuration named '" + form.name.trim() + "'." : null;
          var serverField = error ? fieldOf(error) : null;
          // (Without a database there are no tables: the prefix is asked for only with one.)
          var prefixError = !form.databaseConnection ? null
            : /^[A-Za-z][A-Za-z0-9_]{0,19}$/.test(form.tablePrefix.trim()) ? null
            : "Letters, digits and underscores, starting with a letter (at most 20).";
          if (!prefixError && serverField === "tablePrefix") { prefixError = error; }
          // Another configuration's tables (same database and prefix): said at the field, before Save.
          var clash = form.databaseConnection && res.data.items.filter(function (x) {
            return x.name !== (form.originalName || "") && x.config.databaseConnection === form.databaseConnection
              && x.config.tablePrefix.toLowerCase() === form.tablePrefix.trim().toLowerCase();
          })[0];
          if (!prefixError && clash) {
            prefixError = form.tablePrefix.trim() + " is used by configuration '" + clash.name + "' on this database: pick another prefix.";
          }
          if (!nameError && serverField === "name") { nameError = error; }
          // Whole numbers within what the gateway keeps (it clamps silently otherwise).
          var numberError = function (v, min, max) {
            var t = String(v).trim();
            if (!/^\d+$/.test(t)) { return "A whole number."; }
            var n = parseInt(t, 10);
            return n < min || n > max ? "From " + min.toLocaleString("en") + " to " + max.toLocaleString("en") + "." : null;
          };
          // Each state colour line a state, "=" and a colour; the first that is not, said at the field.
          var badColor = colorLines(form.stateColors).filter(function (l) { return !/^(.+?)\s*[=:]\s*#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(l); })[0];
          var colorError = badColor ? "\"" + badColor + "\" is not a state and a colour, such as Cleaning = #2f6fb0." : null;
          if (!colorError && serverField === "stateColors") { colorError = error; }
          var invalid = !!((nameError && serverField !== "name") || (prefixError && serverField !== "tablePrefix") || (colorError && serverField !== "stateColors") || numberError(form.maxPens, 1, 100) || numberError(form.maxRangeDays, 1, 36600)
            || numberError(form.maxExportPoints, 1000, 20000000));

          var card = function (id, title, kids) {
            return h("div", { key: id, id: "pcu-sec-" + id, style: { marginBottom: 24, scrollMarginTop: width < 900 ? 72 : 16 } },
              h(ui.Card, { title: title.toUpperCase() }, h("div", { style: { padding: "4px 16px 12px" } }, kids)));
          };

          var form1 = [
            card("general", "General", [
              h(Field, { key: "n", name: "name", label: "Name", required: true, error: shown("name", nameError),
                help: "The chart component's configuration prop names it, such as default. Renaming does not move saved charts: after a rename, set the components' configuration prop to the new name." },
                h(Input, { value: form.name, testId: "pcu-f-name", onChange: function (v) { set("name", v); } })),
              h(Field, { key: "d", name: "description", label: "Description" },
                h(Input, { value: form.description, testId: "pcu-f-description", onChange: function (v) { set("description", v); } })),
              h(Field, { key: "e", name: "enabled", label: "Enabled" },
                h(ui.Checkbox, { key: "en" + gen, label: "Charts may use this configuration", defaultValue: form.enabled,
                  onChange: function (ev) { set("enabled", ev.target.checked); } }))]),
            card("charts", "Saved Charts", [
              h(Field, { key: "db", name: "databaseConnection", label: "Database Connection",
                help: "Saved charts are stored in this Ignition database connection. Tables are created and extended automatically. None: charts can be explored and shared as links, not saved." },
                h(Select, { value: form.databaseConnection, testId: "pcu-f-db",
                  options: withMissing(data.connections, form.databaseConnection, "None"),
                  onChange: function (v) {
                    // A prefix not typed yet that another configuration uses on this database: the
                    // first free one is suggested instead (pcu_, pcu2_, ...), so the form starts right.
                    var next = Object.assign({}, form, { databaseConnection: v });
                    var used = function (pfx) {
                      return res.data.items.some(function (x) {
                        return x.name !== (form.originalName || "") && x.config.databaseConnection === v
                          && x.config.tablePrefix.toLowerCase() === pfx.toLowerCase();
                      });
                    };
                    if (v && !touched.tablePrefix && used(next.tablePrefix.trim() || "pcu_")) {
                      for (var k = 2; k < 100; k++) { if (!used("pcu" + k + "_")) { next.tablePrefix = "pcu" + k + "_"; break; } }
                    }
                    setForm(next); setError(null);
                    if (!touched.databaseConnection) { var tt = Object.assign({}, touched); tt.databaseConnection = true; setTouched(tt); }
                  } })),
              // (No database, no tables: the prefix shows once a database is picked.)
              form.databaseConnection ? h(Field, { key: "p", name: "tablePrefix", label: "Table Prefix", required: true, error: shown("tablePrefix", prefixError),
                help: "Put in front of every table name, such as pcu_ for pcu_chart. Two configurations on one database need different prefixes." },
                h(Input, { value: form.tablePrefix, testId: "pcu-f-prefix", onChange: function (v) { set("tablePrefix", v); } })) : null]),
            card("access", "Permissions", [
              h(Field, { key: "a", name: "adminRole", label: "Admin Role",
                help: "Users with this role manage every saved chart and every note." },
                h(Input, { value: form.adminRole, testId: "pcu-f-admin", onChange: function (v) { set("adminRole", v); } })),
              h(Field, { key: "s", name: "saveRoles", label: "Roles That May Save",
                help: "One role per line. Empty: every signed-in user. Anonymous sessions never save." },
                h(Area, { value: form.saveRoles, testId: "pcu-f-save-roles", onChange: function (v) { set("saveRoles", v); } })),
              h(Field, { key: "sh", name: "shareRoles", label: "Roles That May Share",
                help: "One role per line. Empty: everyone who may save." },
                h(Area, { value: form.shareRoles, testId: "pcu-f-share-roles", onChange: function (v) { set("shareRoles", v); } })),
              h(Field, { key: "nr", name: "noteRoles", label: "Roles That May Add Notes",
                help: "Notes are annotations in the pens' historian, the same ones system.historian.storeAnnotations writes. One role per line. Empty: everyone who may save." },
                h(Area, { value: form.noteRoles, testId: "pcu-f-note-roles", onChange: function (v) { set("noteRoles", v); } }))]),
            card("tags", "Tags and Historians", [
              h(Field, { key: "h", name: "historianProviders", label: "Allowed Historians",
                help: "Pens read only from the ticked historians. None ticked: every historian." },
                historians.length ? h("div", { "data-testid": "pcu-f-historians" }, historians.map(function (hp) {
                  var on = form.historianProviders.indexOf(hp) >= 0;
                  return h("div", { key: hp + gen, style: { margin: "4px 0" } }, h(ui.Checkbox, {
                    label: hp + (data.historians.indexOf(hp) < 0 ? " (missing)" : ""), defaultValue: on,
                    onChange: function (ev) {
                      var cur = form.historianProviders.filter(function (x) { return x !== hp; });
                      set("historianProviders", ev.target.checked ? cur.concat([hp]) : cur);
                    } }));
                })) : h("div", { style: { color: MUTED, fontSize: 14 } }, "No historians on this gateway.")),
              h(Field, { key: "r", name: "browseRoots", label: "Tag Browser Roots",
                help: "One tag path per line, such as [default]Plant. The tag browser starts here and pens must be under one of them. Empty: every tag provider (" + data.tagProviders.join(", ") + ")." },
                h(Area, { value: form.browseRoots, testId: "pcu-f-roots", placeholder: "[default]Plant",
                  onChange: function (v) { set("browseRoots", v); } }))]),
            card("limits", "Limits", [
              h(Field, { key: "mp", name: "maxPens", label: "Maximum Pens", error: shown("maxPens", numberError(form.maxPens, 1, 100)),
                help: "Most pens on one chart (1 to 100)." },
                h(Input, { value: form.maxPens, testId: "pcu-f-max-pens", onChange: function (v) { set("maxPens", v); } })),
              h(Field, { key: "mr", name: "maxRangeDays", label: "Maximum Range (days)", error: shown("maxRangeDays", numberError(form.maxRangeDays, 1, 36600)),
                help: "The longest time range a chart may show or export." },
                h(Input, { value: form.maxRangeDays, testId: "pcu-f-max-range", onChange: function (v) { set("maxRangeDays", v); } })),
              h(Field, { key: "me", name: "maxExportPoints", label: "Maximum Export Points", error: shown("maxExportPoints", numberError(form.maxExportPoints, 1000, 20000000)),
                help: "Most stored points in one CSV or Excel export." },
                h(Input, { value: form.maxExportPoints, testId: "pcu-f-max-export",
                  onChange: function (v) { set("maxExportPoints", v); } }))]),
            card("overlays", "Overlays", [
              h(Field, { key: "j", name: "alarmJournal", label: "Alarm Journal",
                help: "Alarms of the pens' tags from this journal can be shown over the chart. None: no alarm overlay." },
                h(Select, { value: form.alarmJournal, testId: "pcu-f-journal",
                  options: withMissing(data.journals, form.alarmJournal, "None"),
                  onChange: function (v) { set("alarmJournal", v); } }))]),
            card("display", "Display", [
              h(Field, { key: "sc", name: "stateColors", label: "State Colours", error: shown("stateColors", colorError),
                help: "Colours of states in step lanes, for every chart of this configuration: one per line, a state's value or label, then a colour, such as Cleaning = #2f6fb0. A chart can still set its own. States not listed get an automatic colour." },
                h(Area, { value: form.stateColors, testId: "pcu-f-state-colors", placeholder: "Auto = #2e7d32\nCleaning = #2f6fb0\nFault = #c62828",
                  onChange: function (v) { set("stateColors", v); } }))])
          ];

          var jump = function (id) {
            var el = document.getElementById("pcu-sec-" + id);
            if (el) { el.scrollIntoView({ behavior: "smooth", block: "start" }); }
          };
          // On a narrow screen the form takes the whole width: the categories are a row of buttons above it.
          var sectionBar = width >= 900 ? null : h("div", { "data-testid": "pcu-section-bar",
              // (A fade at the right edge says the row goes on.)
              // (It stays at the top while the form scrolls, so a lower section is one tap away.)
              style: { display: "flex", gap: 8, overflowX: "auto", padding: "8px 0 12px", margin: "0 0 4px",
                position: "sticky", top: 0, zIndex: 5, background: "#fff",
                maskImage: "linear-gradient(to right, #000 calc(100% - 32px), transparent)",
                WebkitMaskImage: "linear-gradient(to right, #000 calc(100% - 32px), transparent)" } },
            SECTIONS.map(function (s) {
              return h("button", { key: s.id, type: "button", onClick: function () { jump(s.id); },
                style: { flex: "0 0 auto", minHeight: 40, padding: "0 14px", border: "1px solid " + BORDER, borderRadius: 20,
                  background: "#fff", color: "#21272a", fontSize: 14, fontFamily: "inherit", cursor: "pointer" } }, s.title);
            }));
          var nav = width < 900 ? null : h("div", { style: { width: 200, flexShrink: 0, position: "sticky", top: 16, alignSelf: "flex-start" } },
            h("div", { style: { fontSize: 13, fontWeight: 700, marginBottom: 8 } }, "CATEGORIES"),
            SECTIONS.map(function (s) {
              return h("a", { key: s.id, href: "#pcu-sec-" + s.id, style: { display: "block", padding: "6px 0 6px 12px",
                  borderLeft: "2px solid " + BORDER, color: "#21272a", textDecoration: "none", fontSize: 14 },
                onClick: function (ev) {
                  ev.preventDefault();
                  var el = document.getElementById("pcu-sec-" + s.id);
                  if (el) { el.scrollIntoView({ behavior: "smooth", block: "start" }); }
                } }, s.title);
            }));

          return h("div", null, header,
            h("div", { style: { padding: "20px 24px 0" } }, crumbs),
            h("div", { style: { display: "flex", justifyContent: "center", gap: 32, padding: "0 24px 24px" } },
              h("div", { style: { width: 640, maxWidth: "100%" }, "data-testid": "pcu-config-form" },
                sectionBar,
                error ? h("div", { style: { marginBottom: 16 }, "data-testid": "pcu-form-error" },
                  h(ui.Alert, { state: "error", isDismissible: false, title: error })) : null,
                form1),
              nav),
            h("div", { style: { position: "sticky", bottom: 0, zIndex: 10, display: "flex",
                justifyContent: "flex-end", gap: 12, padding: "12px 24px", background: "#fff",
                borderTop: "1px solid " + BORDER, boxShadow: "0 -2px 8px rgba(0,0,0,0.06)" } },
              !error && attempted && invalid ? h("div", { role: "alert", "data-testid": "pcu-footer-error",
                style: { flex: 1, color: RED, fontSize: 14, alignSelf: "center" } }, "Not saved: correct the marked fields.") : null,
              error ? h("div", { role: "alert", "data-testid": "pcu-footer-error",
                style: { flex: 1, color: RED, fontSize: 14, alignSelf: "center", overflow: "hidden", textOverflow: "ellipsis",
                  whiteSpace: "nowrap" }, title: error }, "Not saved: " + error) : null,
              h(Btn, { onClick: leave, testId: "pcu-f-cancel" }, "Cancel"),
              h(Btn, { primary: true, onClick: function () { save(false); }, disabled: busy || (!dirty && !!name), testId: "pcu-f-save",
                title: invalid ? "Correct the marked fields first" : !dirty && name ? "Nothing changed" : "" },
                busy ? "Saving…" : name ? "Save Changes" : "Create Configuration")),
            move ? h(Modal, { title: "Use other tables for saved charts?", onClose: function () { setMove(null); },
                footer: [h(Btn, { key: "c", onClick: function () { setMove(null); } }, "Cancel"),
                  h(Btn, { key: "s", primary: true, testId: "pcu-confirm-move", onClick: function () { save(true); } }, "Save Changes")] },
              "The charts saved so far are in " + move.from + ". With this change the configuration uses " + move.to
              + ", so those charts no longer show to its users. They stay in the database, and changing it back shows them again.") : null,
            leaving ? h(Modal, { title: "Leave without saving?", onClose: function () { setLeaving(null); },
                footer: [h(Btn, { key: "s", onClick: function () { setLeaving(null); }, testId: "pcu-keep-editing" }, "Keep Editing"),
                  h(Btn, { key: "l", primary: true, testId: "pcu-confirm-leave", onClick: function () {
                    dirtyRef.current = false;
                    // (Back past this page's extra history entry, to where the user came from.)
                    if (leaving === "back") { window.history.go(-2); } else { navigate(leaving); }
                  } }, "Discard Changes")] },
              "Your changes to this configuration are not saved.") : null);
        }

        function ConfigurationsPage() {
          var loc = Router.useLocation();
          var idx = loc.pathname.indexOf(ROUTE);
          var rest = idx >= 0 ? loc.pathname.slice(idx + ROUTE.length) : "";
          var m = /^\/edit\/(.+?)\/?$/.exec(rest);
          if (m) {
            var name = decodeURIComponent(m[1]);
            return h(EditPage, { key: "edit:" + name, name: name });
          }
          if (/^\/create\/?$/.test(rest)) {
            var from = new URLSearchParams(loc.search).get("from");
            return h(EditPage, { key: "create:" + (from || ""), name: null, from: from });
          }
          return h(ListPage, null);
        }

        _export("ConfigurationsPage", ConfigurationsPage);
      }
    };
  }
);
