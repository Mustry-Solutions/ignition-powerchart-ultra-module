#!/usr/bin/env python3
"""Writes the sample project's Perspective views and page configuration (sample/project).
Run after changing it: python3 sample/tools/gen_views.py"""
import json
import os

ROOT = os.path.join(os.path.dirname(__file__), '..', 'project', 'com.inductiveautomation.perspective')
RESOURCE = {"scope": "G", "version": 1, "restricted": False, "overridable": True, "files": ["view.json"],
            "attributes": {}}


def write(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w') as f:
        json.dump(obj, f, indent=2, ensure_ascii=False)
        f.write('\n')


def label(name, text=None, binding=None, style=None):
    c = {"type": "ia.display.label", "version": 0, "meta": {"name": name},
         "props": {"style": style or {"fontSize": "13px"}}, "position": {"shrink": 0}}
    if text is not None:
        c["props"]["text"] = text
    if binding:
        c["propConfig"] = {"props.text": {"binding": binding}}
    return c


def button(name, text, action, visible_expr):
    """A header button running a built-in client action (login, logout)."""
    return {"type": "ia.input.button", "version": 0, "meta": {"name": name},
            "props": {"text": text, "style": {"fontSize": "13px"}},
            "position": {"shrink": 0, "basis": "90px"},
            "propConfig": {"position.display": {"binding": {"type": "expr", "config": {"expression": visible_expr}}}},
            "events": {"component": {"onActionPerformed": {"type": action, "scope": "C", "config": {}}}}}


def link(name, text, url, dark=False):
    style = {"fontSize": "13px", "marginLeft": "12px"}
    if dark:
        style["color"] = "#a9cbf7"
    return {"type": "ia.navigation.link", "version": 0, "meta": {"name": name},
            "props": {"text": text, "url": url, "style": style}, "position": {"shrink": 0}}


# The header's colours on a light page and, beside a chart with theme "dark", on a dark one.
LIGHT = {"surface": "#fcfcfb", "raised": "#ffffff", "line": "#e0dfd9", "ink": "#0b0b0b", "ink2": "#52514e"}
DARK = {"surface": "#1a1a19", "raised": "#232322", "line": "#3b3a37", "ink": "#ececea", "ink2": "#a6a59f"}


def header(title, dark=False):
    user_expr = ("if({session.props.auth.authenticated}, 'Signed in as ' + {session.props.auth.user.userName},"
                 " 'Not signed in')")
    c = DARK if dark else LIGHT
    # Wraps on a phone: the links go to a second line instead of off the screen.
    return {"type": "ia.container.flex", "version": 0, "meta": {"name": "header"},
            "position": {"shrink": 0, "basis": "auto"},
            "props": {"direction": "row", "alignItems": "center", "wrap": "wrap",
                      "style": {"padding": "6px 12px", "borderBottom": "1px solid " + c["line"], "gap": "4px 12px",
                                "backgroundColor": c["raised"], "minHeight": "44px"}},
            "children": [
                label("title", title, style=dict({"fontSize": "16px", "fontWeight": "600"}, **({"color": c["ink"]} if dark else {}))),
                link("trends", "Trends", "/trends", dark),
                link("overview", "Overview", "/overview", dark),
                link("restricted", "Restricted", "/restricted", dark),
                link("timescale", "Timescale", "/timescale", dark),
                link("dashboard", "Dashboard", "/dashboard", dark),
                link("batches", "Batches", "/batches", dark),
                link("pump", "Pump", "/pump", dark),
                link("sync", "Synchronised", "/sync", dark),
                link("dark", "Dark", "/dark", dark),
                {"type": "ia.container.flex", "version": 0, "meta": {"name": "spacer"}, "position": {"grow": 1},
                 "props": {}},
                label("user", binding={"type": "expr", "config": {"expression": user_expr}},
                      style={"fontSize": "12px", "color": c["ink2"]}),
                button("signIn", "Sign in", "login", "!{session.props.auth.authenticated}"),
                button("signOut", "Sign out", "logout", "{session.props.auth.authenticated}"),
            ]}


def chart(props, bound=False, chart_id=True):
    c = {"type": "mustrysolutions.powerchartultra.chart", "version": 0, "meta": {"name": "PowerChartUltra"},
         "position": {"grow": 1, "basis": "400px"}, "props": props, "propConfig": {}}
    if chart_id:
        c["propConfig"]["props.chartId"] = {"binding": {"type": "property", "config": {"path": "view.params.chartId"}}}
    if bound:
        # Bound pens and annotations from PostgreSQL, re-read when the visible range moves
        # (the component writes it to props.output). See pcudemo.labPens and the README.
        c["propConfig"]["props.boundPens"] = {"binding": {
            "type": "property", "config": {"path": "this.props.output"},
            "transforms": [{"type": "script", "code": "\treturn pcudemo.labPens(value)"}]}}
        c["propConfig"]["props.annotations"] = {"binding": {
            "type": "property", "config": {"path": "this.props.output"},
            "transforms": [{"type": "script", "code": "\treturn pcudemo.batchNotes(value)"}]}}
    return c


def dashboard_tile(name, pens, span, extra=None):
    """One clean chart on the dashboard: only the plot, its legend and hover values."""
    c = chart(dict({"configuration": "default", "display": "clean", "chartUrl": "", "newChartUrl": "",
                    "urlState": False, "panel": {"open": False, "width": 320},
                    "initial": {"pens": [{"path": p} for p in pens], "span": span, "live": True,
                                "stacked": False}}, **(extra or {})), chart_id=False)
    c["meta"]["name"] = name
    c["position"] = {"grow": 1, "basis": "0px"}
    c["props"]["style"] = {"border": "1px solid #e0dfd9", "borderRadius": "6px", "backgroundColor": "#ffffff"}
    return c


def dashboard():
    # Tiles wrap: two side by side on a desktop, one under the other on a phone.
    tiles = [
        dashboard_tile("flow", ["[default]PowerChartDemo/Line1/Flow", "[default]PowerChartDemo/Line2/Flow"], "1h"),
        dashboard_tile("level", ["[default]PowerChartDemo/Tank/Level"], "8h"),
        dashboard_tile("pressure", ["[default]PowerChartDemo/Line1/Pressure", "[default]PowerChartDemo/Line1/Temperature"], "1d"),
        dashboard_tile("pump", ["[default]PowerChartDemo/Line1/PumpRunning", "[default]PowerChartDemo/Line1/Mode"], "1d"),
    ]
    for t in tiles:
        t["position"] = {"grow": 1, "shrink": 1, "basis": "560px"}
        t["props"]["style"]["minHeight"] = "240px"
        # Every tile follows the time range at the top of the dashboard.
        t["propConfig"]["props.range"] = {"binding": {"type": "property", "config": {"path": "/root/bar/timeRange.props.value"}}}
    # One tile with a range of its own, which it says at its top right: the last 24 hours.
    own = dashboard_tile("day", ["[default]PowerChartDemo/Line1/Pressure", "[default]PowerChartDemo/Line2/Pressure",
                                 "[default]PowerChartDemo/Line1/Temperature", "[default]PowerChartDemo/Tank/Level"], "1d")
    own["position"] = {"grow": 1, "shrink": 1, "basis": "560px"}
    own["props"]["style"]["minHeight"] = "240px"
    tiles.append(own)
    grid = {"type": "ia.container.flex", "version": 0, "meta": {"name": "grid"}, "position": {"grow": 1, "basis": "400px"},
            "props": {"direction": "row", "wrap": "wrap", "alignContent": "stretch",
                      "style": {"gap": "12px", "padding": "12px", "overflowY": "auto"}},
            "children": tiles}
    # The time range of the whole dashboard: one picker, its value bound to every tile's range.
    time_range = {"type": "mustrysolutions.powerchartultra.timerange", "version": 0, "meta": {"name": "timeRange"},
                  "position": {"shrink": 0},
                  # (value starts as from and to, so the tiles bound to it have a range before the
                  # component has started; else they would show a binding error for a moment.)
                  "props": {"from": "now-8h", "to": "now", "value": {"from": "now-8h", "to": "now"}}}
    bar = {"type": "ia.container.flex", "version": 0, "meta": {"name": "bar"}, "position": {"shrink": 0},
           "props": {"direction": "row", "justify": "flex-end", "alignItems": "center",
                     "style": {"padding": "8px 12px 0 12px", "gap": "8px"}},
           "children": [label("rangeLabel", "Time range", style={"fontSize": "12px", "color": "#52514e"}), time_range]}
    return {"custom": {}, "params": {}, "propConfig": {},
            "props": {"defaultSize": {"width": 1280, "height": 760}},
            "root": {"type": "ia.container.flex", "version": 0, "meta": {"name": "root"},
                     "props": {"direction": "column", "style": {"backgroundColor": "#f4f4f2"}},
                     "children": [header("PowerChart Ultra: clean charts on a dashboard"), bar, grid]}}


def batches_chart():
    # The last 6 hours compared with the three batches before: compareTo is bound to their
    # starts, each at the same point in its batch as the chart's start (pcudemo.earlierBatches).
    c = chart({
        "configuration": "default",
        "chartUrl": "",
        "newChartUrl": "",
        "urlKey": "batch",
        "initial": {"pens": [{"path": "[default]PowerChartDemo/Line1/Flow"},
                             {"path": "[default]PowerChartDemo/Line1/Mode"}],
                    "span": "6h", "live": False, "stacked": False},
        "compareTo": [],
    }, chart_id=False)
    c["propConfig"]["props.compareTo"] = {"binding": {
        "type": "property", "config": {"path": "this.props.output"},
        "transforms": [{"type": "script", "code": "\treturn pcudemo.earlierBatches(value)"}]}}
    return c


def script_button(name, text, script):
    """A button running a script when pressed."""
    return {"type": "ia.input.button", "version": 0, "meta": {"name": name},
            "props": {"text": text, "style": {"fontSize": "13px"}}, "position": {"shrink": 0},
            "events": {"component": {"onActionPerformed": {"type": "script", "scope": "G", "config": {"script": "\t" + script}}}}}


def runs_page():
    """The line 2 pump's runs, as an event list would open them: the chart's view prop (Chain View or
    Capsule Time of the condition Running, which the prop adds) bound to view.custom.compare, which each
    button sets (pcudemo.runView)."""
    c = chart({
        "configuration": "default",
        "chartUrl": "",
        "newChartUrl": "",
        "urlKey": "runs",
        "initial": {"pens": [{"path": "[default]PowerChartDemo/Line2/Flow"}], "span": "2d", "live": True, "stacked": False},
    }, chart_id=False)
    c["propConfig"]["props.view"] = {"binding": {"type": "property", "config": {"path": "view.custom.compare"}}}
    bar = {"type": "ia.container.flex", "version": 0, "meta": {"name": "bar"}, "position": {"shrink": 0},
           "props": {"direction": "row", "alignItems": "center", "style": {"padding": "8px 12px", "gap": "8px"}},
           "children": [script_button("latest", "Latest run against the golden run", "self.view.custom.compare = pcudemo.runView('latest')"),
                        script_button("chain", "Last 5 runs end to end", "self.view.custom.compare = pcudemo.runView('chain')")]}
    return {"custom": {"compare": {}}, "params": {}, "propConfig": {"custom.compare": {"persistent": True}},
            "props": {"defaultSize": {"width": 1280, "height": 760}},
            "root": {"type": "ia.container.flex", "version": 0, "meta": {"name": "root"},
                     "props": {"direction": "column", "style": {"backgroundColor": LIGHT["surface"]}},
                     "children": [header("PowerChart Ultra: pump runs from a list"), bar, c]}}


def caption(name, text):
    return label(name, text, style={"fontSize": "12px", "color": "#52514e", "padding": "0 2px"})


def sync_tile(name, pens, group, extra=None):
    """A clean chart for the synchronised page, in a sync group (or none)."""
    t = dashboard_tile(name, pens, "8h", dict({"syncGroup": group}, **(extra or {})))
    t["position"] = {"grow": 1, "basis": "200px"}
    return t


def sync_tile_view():
    # An embedded view with one clean chart in the group "plant": a group reaches across embedded
    # views on one page. Its configuration allows 7 days at most: of a longer group range it
    # shows the latest 7 days.
    tile = sync_tile("tile", ["[default]PowerChartDemo/Line1/Temperature"], "plant", {"configuration": "restricted", "cleanNavigation": True})
    tile["props"]["style"] = {"backgroundColor": "#ffffff"}
    return {"custom": {}, "params": {}, "propConfig": {},
            "props": {"defaultSize": {"width": 420, "height": 260}},
            "root": {"type": "ia.container.flex", "version": 0, "meta": {"name": "root"},
                     "props": {"direction": "column"}, "children": [tile]}}


def column(name, children, basis="240px"):
    return {"type": "ia.container.flex", "version": 0, "meta": {"name": name},
            "position": {"grow": 1, "shrink": 1, "basis": basis},
            "props": {"direction": "column", "style": {"gap": "4px", "minHeight": "240px"}}, "children": children}


def sync_page():
    """Charts in one sync group share their time: hover and x-trace, zoom, pan, Go to now and Live."""
    def full(name, pens, key, range_bound=False):
        c = chart({"configuration": "default", "chartUrl": "", "newChartUrl": "", "urlKey": key,
                   "syncGroup": "plant", "panel": {"open": False, "width": 320},
                   "initial": {"pens": [{"path": p} for p in pens], "span": "8h", "live": True, "stacked": False}},
                  chart_id=False)
        c["meta"]["name"] = name
        # (Tall enough for the toolbar, the plot and the legend also on a phone, where the toolbar wraps.)
        c["position"] = {"grow": 1, "shrink": 0, "basis": "400px"}
        c["props"]["style"] = {"border": "1px solid #e0dfd9", "borderRadius": "6px", "backgroundColor": "#ffffff"}
        if range_bound:
            # The time range at the top moves this chart, and with it the whole group.
            c["propConfig"]["props.range"] = {"binding": {"type": "property",
                                                          "config": {"path": "/root/bar/timeRange.props.value"}}}
        return c
    embedded = {"type": "ia.display.view", "version": 0, "meta": {"name": "embedded"},
                "position": {"grow": 1, "basis": "200px"},
                "props": {"path": "SyncTile", "useDefaultViewWidth": False, "useDefaultViewHeight": False,
                          "style": {"border": "1px solid #e0dfd9", "borderRadius": "6px", "overflow": "hidden"}}}
    tiles = {"type": "ia.container.flex", "version": 0, "meta": {"name": "tiles"},
             "position": {"shrink": 0, "basis": "auto"},
             "props": {"direction": "row", "wrap": "wrap", "style": {"gap": "12px"}},
             "children": [
                 column("plantTile", [caption("plantCaption", "Group plant, in an embedded view, at most 7 days"),
                                      embedded]),
                 column("otherTile", [caption("otherCaption", "Group other: does not follow plant"),
                                      sync_tile("other", ["[default]PowerChartDemo/Tank/Level"], "other")]),
                 column("aloneTile", [caption("aloneCaption", "No group: not synchronised"),
                                      sync_tile("alone", ["[default]PowerChartDemo/Line2/Pressure"], "")]),
             ]}
    charts = {"type": "ia.container.flex", "version": 0, "meta": {"name": "charts"},
              "position": {"grow": 1, "basis": "600px"},
              "props": {"direction": "column", "style": {"gap": "12px", "padding": "12px", "overflowY": "auto"}},
              "children": [
                  caption("intro", "The charts in group plant share their time: point at one and the others show the "
                                   "trace there; a zoom, pan, Go to now or Live moves them all. Each keeps its own pens "
                                   "and axes. The time range above moves the first chart, and so the whole group."),
                  full("line1", ["[default]PowerChartDemo/Line1/Flow", "[default]PowerChartDemo/Line1/Pressure"],
                       "line1", range_bound=True),
                  full("tank", ["[default]PowerChartDemo/Tank/Level", "[default]PowerChartDemo/Line1/Temperature"],
                       "tank"),
                  tiles]}
    time_range = {"type": "mustrysolutions.powerchartultra.timerange", "version": 0, "meta": {"name": "timeRange"},
                  "position": {"shrink": 0},
                  "props": {"from": "now-8h", "to": "now", "value": {"from": "now-8h", "to": "now"}}}
    bar = {"type": "ia.container.flex", "version": 0, "meta": {"name": "bar"}, "position": {"shrink": 0},
           "props": {"direction": "row", "justify": "flex-end", "alignItems": "center",
                     "style": {"padding": "8px 12px 0 12px", "gap": "8px"}},
           "children": [label("rangeLabel", "Time range", style={"fontSize": "12px", "color": "#52514e"}), time_range]}
    return {"custom": {}, "params": {}, "propConfig": {},
            "props": {"defaultSize": {"width": 1280, "height": 1100}},
            "root": {"type": "ia.container.flex", "version": 0, "meta": {"name": "root"},
                     "props": {"direction": "column", "style": {"backgroundColor": "#f4f4f2"}},
                     "children": [header("PowerChart Ultra: synchronised charts"), bar, charts]}}


def two_charts_page():
    """Two full charts that both keep the default urlKey: the first keeps the address bar, the second
    stays out of it (and the Designer says so on it). The second keeps the default chartUrl: a saved
    chart opened in it leaves the address alone too."""
    def full(name, pens, urls=False):
        props = {"configuration": "default", "chartUrl": "", "newChartUrl": "", "panel": {"open": False, "width": 320},
                 "initial": {"pens": [{"path": p} for p in pens], "span": "8h", "live": True, "stacked": False}}
        if urls:
            # (The component's defaults: /trends/{chartId} and /trends.)
            del props["chartUrl"], props["newChartUrl"]
        c = chart(props, chart_id=False)
        c["meta"]["name"] = name
        c["position"] = {"grow": 1, "shrink": 1, "basis": "300px"}
        return c
    return {"custom": {}, "params": {}, "propConfig": {},
            "props": {"defaultSize": {"width": 1280, "height": 900}},
            "root": {"type": "ia.container.flex", "version": 0, "meta": {"name": "root"},
                     "props": {"direction": "column", "style": {"backgroundColor": "#fcfcfb"}},
                     "children": [header("PowerChart Ultra: two charts with one urlKey"),
                                  label("intro", "Both charts keep the default urlKey: only the first keeps its "
                                                 "chart in the address bar. Give each chart its own urlKey.",
                                        style={"fontSize": "12px", "color": "#52514e", "padding": "6px 12px"}),
                                  full("first", ["[default]PowerChartDemo/Line1/Flow"]),
                                  full("second", ["[default]PowerChartDemo/Tank/Level"], urls=True)]}}


def limited_page():
    """A chart whose configuration allows 7 days at most is the only chart of its group that follows
    the Time Range: of a longer range it shows the latest 7 days, and the group gets the whole range."""
    week = sync_tile("week", ["[default]PowerChartDemo/Line1/Temperature"], "limited", {"configuration": "restricted"})
    week["propConfig"]["props.range"] = {"binding": {"type": "property", "config": {"path": "/root/bar/timeRange.props.value"}}}
    free = sync_tile("free", ["[default]PowerChartDemo/Tank/Level"], "limited")
    for t in (week, free):
        t["props"]["style"]["minHeight"] = "240px"
    time_range = {"type": "mustrysolutions.powerchartultra.timerange", "version": 0, "meta": {"name": "timeRange"},
                  "position": {"shrink": 0},
                  "props": {"from": "now-8h", "to": "now", "value": {"from": "now-8h", "to": "now"}}}
    bar = {"type": "ia.container.flex", "version": 0, "meta": {"name": "bar"}, "position": {"shrink": 0},
           "props": {"direction": "row", "justify": "flex-end", "alignItems": "center",
                     "style": {"padding": "8px 12px 0 12px", "gap": "8px"}},
           "children": [label("rangeLabel", "Time range", style={"fontSize": "12px", "color": "#52514e"}), time_range]}
    charts = {"type": "ia.container.flex", "version": 0, "meta": {"name": "charts"},
              "position": {"grow": 1, "basis": "400px"},
              "props": {"direction": "column", "style": {"gap": "12px", "padding": "12px"}},
              "children": [column("weekTile", [caption("weekCaption", "Follows the time range, at most 7 days"), week]),
                           column("freeTile", [caption("freeCaption", "Same group, no limit"), free])]}
    return {"custom": {}, "params": {}, "propConfig": {},
            "props": {"defaultSize": {"width": 1280, "height": 760}},
            "root": {"type": "ia.container.flex", "version": 0, "meta": {"name": "root"},
                     "props": {"direction": "column", "style": {"backgroundColor": "#f4f4f2"}},
                     "children": [header("PowerChart Ultra: a range longer than a chart allows"), bar, charts]}}


def own_range_page():
    """A Time Range above two charts: one bound to it, one with a range of its own that says the
    same From and To. A zoom in the bound chart moves the Time Range; one in the other does not."""
    def full(name, key):
        c = chart({"configuration": "default", "chartUrl": "", "newChartUrl": "", "urlKey": key,
                   "panel": {"open": False, "width": 320},
                   "initial": {"pens": [{"path": "[default]PowerChartDemo/Line1/Flow"}], "span": "8h", "live": True,
                               "stacked": False}}, chart_id=False)
        c["meta"]["name"] = name
        c["position"] = {"grow": 1, "shrink": 0, "basis": "320px"}
        return c
    bound = full("bound", "b")
    bound["propConfig"]["props.range"] = {"binding": {"type": "property", "config": {"path": "/root/bar/timeRange.props.value"}}}
    own = full("own", "o")
    own["props"]["range"] = {"from": "now-8h", "to": "now"}
    time_range = {"type": "mustrysolutions.powerchartultra.timerange", "version": 0, "meta": {"name": "timeRange"},
                  "position": {"shrink": 0},
                  "props": {"from": "now-8h", "to": "now", "value": {"from": "now-8h", "to": "now"}}}
    bar = {"type": "ia.container.flex", "version": 0, "meta": {"name": "bar"}, "position": {"shrink": 0},
           "props": {"direction": "row", "justify": "flex-end", "alignItems": "center",
                     "style": {"padding": "8px 12px 0 12px", "gap": "8px"}},
           "children": [label("rangeLabel", "Time range", style={"fontSize": "12px", "color": "#52514e"}), time_range]}
    charts = {"type": "ia.container.flex", "version": 0, "meta": {"name": "charts"},
              "position": {"grow": 1, "basis": "600px"},
              "props": {"direction": "column", "style": {"gap": "12px", "padding": "12px"}},
              "children": [caption("boundCaption", "Follows the time range above"), bound,
                           caption("ownCaption", "Its own range, Last 8 hours too: does not move the time range"), own]}
    return {"custom": {}, "params": {}, "propConfig": {},
            "props": {"defaultSize": {"width": 1280, "height": 900}},
            "root": {"type": "ia.container.flex", "version": 0, "meta": {"name": "root"},
                     "props": {"direction": "column", "style": {"backgroundColor": "#f4f4f2"}},
                     "children": [header("PowerChart Ultra: a range of its own beside a time range"), bar, charts]}}


def pinned_page():
    """A saved chart's page (/pinned/:chartId) with a clean tile beside it that opens the chart typed
    in the field above it: the page's chart owns the address, the tile opens its own chartId."""
    main = chart({"configuration": "default", "chartUrl": "/pinned/{chartId}", "newChartUrl": "/pinned",
                  "initial": {"pens": [{"path": "[default]PowerChartDemo/Line1/Flow"}], "span": "8h", "live": True,
                              "stacked": False}})
    tile = dashboard_tile("tile", [], "8h", {"chartUrl": "/pinned/{chartId}", "newChartUrl": "/pinned"})
    tile["position"] = {"grow": 1, "shrink": 0, "basis": "240px"}
    tile["propConfig"]["props.chartId"] = {"binding": {"type": "property",
                                                       "config": {"path": "/root/tileBar/tileId.props.text"}}}
    field = {"type": "ia.input.text-field", "version": 0, "meta": {"name": "tileId"}, "position": {"basis": "240px"},
             "props": {"text": "", "placeholder": "Saved chart id for the tile"}}
    bar = {"type": "ia.container.flex", "version": 0, "meta": {"name": "tileBar"}, "position": {"shrink": 0},
           "props": {"direction": "row", "alignItems": "center", "style": {"padding": "8px 12px 0 12px", "gap": "8px"}},
           "children": [label("tileLabel", "Tile shows", style={"fontSize": "12px", "color": "#52514e"}), field]}
    return {"custom": {}, "params": {"chartId": ""},
            "propConfig": {"params.chartId": {"paramDirection": "input", "persistent": True}},
            "props": {"defaultSize": {"width": 1280, "height": 900}},
            "root": {"type": "ia.container.flex", "version": 0, "meta": {"name": "root"},
                     "props": {"direction": "column", "style": {"backgroundColor": "#fcfcfb"}},
                     "children": [header("PowerChart Ultra: a tile beside a saved chart's page"), main, bar, tile]}}


def late_page():
    """A saved chart's page (/late/:chartId) whose chartId binding comes a few seconds after the chart
    started (a script transform that waits): a link to a saved chart with changes on top keeps them."""
    c = chart({"configuration": "default", "chartUrl": "/late/{chartId}", "newChartUrl": "/late",
               "initial": {"pens": [{"path": "[default]PowerChartDemo/Line1/Flow"}], "span": "8h", "live": True,
                           "stacked": False}})
    c["propConfig"]["props.chartId"]["binding"]["transforms"] = [
        {"type": "script", "code": "\timport time\n\ttime.sleep(4)\n\treturn value"}]
    return view("PowerChart Ultra: a chartId binding that comes late", c, {"chartId": ""})


def long_text_page():
    """A bound pen of text values far longer than a chart keeps (two that differ only at their end):
    the chart shows them cut as the gateway cuts a tag's, an export writes them whole, and an Excel
    file of a value longer than a cell holds is refused."""
    c = chart({"configuration": "default", "chartUrl": "", "newChartUrl": "", "urlState": False,
               "panel": {"open": False, "width": 320}, "boundPens": [],
               "initial": {"pens": [], "span": "8h", "live": True, "stacked": False}}, chart_id=False)
    c["propConfig"]["props.boundPens"] = {"binding": {
        "type": "property", "config": {"path": "this.props.output"},
        "transforms": [{"type": "script", "code": (
            "\timport time\n"
            "\thour = int(time.time() / 3600) * 3600000\n"
            "\thead = u'Line stopped: ' * 3000\n"
            "\treturn [{'id': 'report', 'name': 'Shift report', 'discrete': True, 'data': [\n"
            "\t\t{'t': hour - 6 * 3600000, 'v': head + u'jam'},\n"
            "\t\t{'t': hour - 4 * 3600000, 'v': head + u'door'},\n"
            "\t\t{'t': hour - 2 * 3600000, 'v': u'Running'}]}]")}]}}
    return view("PowerChart Ultra: long text values", c)


def steps_page():
    """Two charts with the line 1 flow set point (deadband style Discrete) in their initial pens: the
    first gives no line, so it starts as a step line, and asks a step line of the flow; the second asks
    a straight line of the set point, which it keeps."""
    def full(name, pens):
        c = chart({"configuration": "default", "chartUrl": "", "newChartUrl": "", "urlKey": name, "urlState": False,
                   "panel": {"open": False, "width": 320},
                   "initial": {"pens": pens, "span": "1d", "live": True, "stacked": False}}, chart_id=False)
        c["meta"]["name"] = name
        c["position"] = {"grow": 1, "shrink": 1, "basis": "300px"}
        return c
    return {"custom": {}, "params": {}, "propConfig": {},
            "props": {"defaultSize": {"width": 1280, "height": 900}},
            "root": {"type": "ia.container.flex", "version": 0, "meta": {"name": "root"},
                     "props": {"direction": "column", "style": {"backgroundColor": "#fcfcfb"}},
                     "children": [header("PowerChart Ultra: step lines from the deadband style"),
                                  full("defaults", [{"path": "[default]PowerChartDemo/Line1/FlowSetpoint"},
                                                    {"path": "[default]PowerChartDemo/Line1/Flow", "line": "step"}]),
                                  full("chosen", [{"path": "[default]PowerChartDemo/Line1/FlowSetpoint", "line": "linear"}])]}}


def view(title, chart_component, params=None, dark=False):
    return {"custom": {}, "params": params or {},
            "propConfig": {"params.chartId": {"paramDirection": "input", "persistent": True}} if params else {},
            "props": {"defaultSize": {"width": 1280, "height": 760}},
            "root": {"type": "ia.container.flex", "version": 0, "meta": {"name": "root"},
                     "props": {"direction": "column",
                               "style": {"backgroundColor": (DARK if dark else LIGHT)["surface"]}},
                     "children": [header(title, dark), chart_component]}}


# The chart's theme bound to the session's: dark under any of Perspective's dark themes.
SESSION_THEME = 'if(indexOf({session.props.theme}, "dark") >= 0, "dark", "light")'


def dark_page():
    """The trend page in the dark theme, on a dark page: the tank level with its limits,
    temperature, flow and two step lanes, and the lab values bound as on /trends. The chart's
    theme is bound to the session's (SESSION_THEME, as the README shows), and the page switches
    the session to Perspective's dark theme while it is open."""
    c = chart({
        "configuration": "default",
        "chartUrl": "/dark/{chartId}",
        "newChartUrl": "/dark",
        "initial": {"pens": [{"path": "[default]PowerChartDemo/Tank/Level", "limits": {"draw": "both"}},
                             {"path": "[default]PowerChartDemo/Line1/Temperature"},
                             {"path": "[default]PowerChartDemo/Line1/Flow"},
                             {"path": "[default]PowerChartDemo/Line1/PumpRunning"},
                             {"path": "[default]PowerChartDemo/Line1/Mode"}],
                    "span": "1d", "live": True, "stacked": False},
        "quickRanges": TREND_RANGES,
        "boundPens": [], "annotations": [],
    }, bound=True)
    c["propConfig"]["props.theme"] = {"binding": {"type": "expr", "config": {"expression": SESSION_THEME}}}
    v = view("PowerChart Ultra: dark theme", c, {"chartId": ""}, dark=True)
    v["root"]["events"] = {"system": {
        "onStartup": {"type": "script", "scope": "G", "config": {"script": "\tself.session.props.theme = 'dark'"}},
        "onShutdown": {"type": "script", "scope": "G", "config": {"script": "\tself.session.props.theme = 'light'"}}}}
    return v


def themed_page():
    """Colours set in the component's style: a dark chart whose grid and accent come from its
    style, and a Time Range in the dark theme."""
    c = chart({"configuration": "default", "theme": "dark", "chartUrl": "", "newChartUrl": "", "urlState": False,
               "initial": {"pens": [{"path": "[default]PowerChartDemo/Line1/Flow"}], "span": "1h", "live": True,
                           "stacked": False},
               "style": {"--pcu-grid": "#ff00ff", "--pcu-accent": "#00a050"}}, chart_id=False)
    picker = {"type": "mustrysolutions.powerchartultra.timerange", "version": 0, "meta": {"name": "TimeRange"},
              "position": {"shrink": 0, "basis": "44px"}, "props": {"theme": "dark", "from": "now-1h", "to": "now"}}
    return view("PowerChart Ultra: colours from the style", {
        "type": "ia.container.flex", "version": 0, "meta": {"name": "body"}, "position": {"grow": 1, "basis": "400px"},
        "props": {"direction": "column"}, "children": [picker, c]}, dark=True)


def config_button(name, config):
    """A button that sets the view's configuration (custom.configuration) from the gateway, as a binding would."""
    return {"type": "ia.input.button", "version": 0, "meta": {"name": name},
            "props": {"text": config.capitalize(), "style": {"fontSize": "13px"}},
            "position": {"shrink": 0, "basis": "110px"},
            "events": {"component": {"onActionPerformed": {"type": "script", "scope": "G", "config": {
                "script": "\tself.view.custom.configuration = '%s'" % config}}}}}


def switch_page():
    """A chart whose configuration two buttons switch (from the gateway, as a binding would): what it
    read under one configuration is read again under the other. /switch/:chartId asks for a saved
    chart through its chartId (chartUrl is empty, so a chart opened from the list is not asked for)."""
    bar = {"type": "ia.container.flex", "version": 0, "meta": {"name": "bar"}, "position": {"shrink": 0},
           "props": {"direction": "row", "alignItems": "center",
                     "style": {"gap": "8px", "padding": "6px 12px", "borderBottom": "1px solid #e0dfd9"}},
           "children": [label("label", "Configuration:"), config_button("useDefault", "default"), config_button("useRestricted", "restricted"),
                        label("current", binding={"type": "property", "config": {"path": "view.custom.configuration"}})]}
    c = chart({"configuration": "default", "chartUrl": "", "newChartUrl": "", "urlKey": "sw",
               "initial": {"pens": [{"path": "[default]PowerChartDemo/Line1/Flow"},
                                    {"path": "[default]PowerChartDemo/Line2/Flow"},
                                    {"path": "[default]PowerChartDemo/Line2/Pressure"}],
                           "span": "8h", "live": True, "stacked": False}})
    c["propConfig"]["props.configuration"] = {"binding": {"type": "property", "config": {"path": "view.custom.configuration"}}}
    return {"custom": {"configuration": "default"}, "params": {"chartId": ""},
            "propConfig": {"params.chartId": {"paramDirection": "input", "persistent": True}},
            "props": {"defaultSize": {"width": 1280, "height": 760}},
            "root": {"type": "ia.container.flex", "version": 0, "meta": {"name": "root"},
                     "props": {"direction": "column", "style": {"backgroundColor": "#fcfcfb"}},
                     "children": [header("PowerChart Ultra: switching configuration"), bar, c]}}


def pair_page():
    """Two full charts, each with its own urlKey, on one saved chart's page (/pair/:chartId): the
    first ("main") opens the chart in the path, and two buttons switch its configuration; the second
    ("side") keeps its saved chart in its own entry of the address, never in the path, and opens the
    chart typed in the field (its chartId binding, which can come after a link opened it)."""
    side_id = {"type": "ia.input.text-field", "version": 0, "meta": {"name": "sideId"}, "position": {"basis": "240px"},
               "props": {"text": "", "placeholder": "Saved chart id for the side chart"}}
    bar = {"type": "ia.container.flex", "version": 0, "meta": {"name": "bar"}, "position": {"shrink": 0},
           "props": {"direction": "row", "alignItems": "center",
                     "style": {"gap": "8px", "padding": "6px 12px", "borderBottom": "1px solid #e0dfd9"}},
           "children": [label("label", "Main chart's configuration:"), config_button("useDefault", "default"),
                        config_button("useRestricted", "restricted"),
                        label("current", binding={"type": "property", "config": {"path": "view.custom.configuration"}}),
                        label("sideLabel", "Side chart:"), side_id]}

    def full(name, key, pens, chart_id):
        c = chart({"configuration": "default", "chartUrl": "/pair/{chartId}", "newChartUrl": "/pair", "urlKey": key,
                   "panel": {"open": False, "width": 320},
                   "initial": {"pens": [{"path": p} for p in pens], "span": "8h", "live": True, "stacked": False}},
                  chart_id=chart_id)
        c["meta"]["name"] = name
        c["position"] = {"grow": 1, "shrink": 1, "basis": "300px"}
        return c
    main = full("main", "main", ["[default]PowerChartDemo/Line1/Flow", "[default]PowerChartDemo/Line1/Temperature",
                                 "[default]PowerChartDemo/Line1/Pressure", "[default]PowerChartDemo/Line1/Mode"], True)
    main["propConfig"]["props.configuration"] = {"binding": {"type": "property", "config": {"path": "view.custom.configuration"}}}
    side = full("side", "side", ["[default]PowerChartDemo/Tank/Level"], False)
    side["propConfig"]["props.chartId"] = {"binding": {"type": "property", "config": {"path": "/root/bar/sideId.props.text"}}}
    return {"custom": {"configuration": "default"}, "params": {"chartId": ""},
            "propConfig": {"params.chartId": {"paramDirection": "input", "persistent": True}},
            "props": {"defaultSize": {"width": 1280, "height": 900}},
            "root": {"type": "ia.container.flex", "version": 0, "meta": {"name": "root"},
                     "props": {"direction": "column", "style": {"backgroundColor": "#fcfcfb"}},
                     "children": [header("PowerChart Ultra: two charts, each with its own urlKey"), bar, main, side]}}


def listing_button(name, text, value):
    """A button that sets the view's choice of listing tags without history (custom.hideTagsWithoutHistory) from the gateway."""
    return {"type": "ia.input.button", "version": 0, "meta": {"name": name},
            "props": {"text": text, "style": {"fontSize": "13px"}},
            "position": {"shrink": 0, "basis": "130px"},
            "events": {"component": {"onActionPerformed": {"type": "script", "scope": "G", "config": {
                "script": "\tself.view.custom.hideTagsWithoutHistory = %s" % value}}}}}


def listing_page():
    """A chart whose hideTagsWithoutHistory prop three buttons set (from the gateway, as a binding would):
    null follows its configuration, true and false override it. Its configuration, listing (browse
    root [default], where the demo's setup markers are memory tags without history), is made by the
    e2e test that uses this page."""
    current = ("if(isNull({view.custom.hideTagsWithoutHistory}), 'as the configuration',"
               " if({view.custom.hideTagsWithoutHistory}, 'hidden', 'listed'))")
    # (The chart's prop as the gateway holds it: a binding runs on the gateway, so a browser's write
    # of the prop shows here once it arrived there.)
    seen = "{../../PowerChartUltra.props.hideTagsWithoutHistory}"
    prop_seen = "'on the gateway: ' + if(isNull(%s), 'null', toStr(%s))" % (seen, seen)
    bar = {"type": "ia.container.flex", "version": 0, "meta": {"name": "bar"}, "position": {"shrink": 0},
           "props": {"direction": "row", "alignItems": "center",
                     "style": {"gap": "8px", "padding": "6px 12px", "borderBottom": "1px solid #e0dfd9"}},
           "children": [label("label", "Tags without history:"),
                        listing_button("asConfiguration", "As configured", "None"),
                        listing_button("hide", "Hide them", "True"),
                        listing_button("list", "List them", "False"),
                        label("current", binding={"type": "expr", "config": {"expression": current}}),
                        label("gatewaySees", binding={"type": "expr", "config": {"expression": prop_seen}})]}
    c = chart({"configuration": "listing", "chartUrl": "", "newChartUrl": "", "urlState": False,
               "hideTagsWithoutHistory": None,
               "initial": {"pens": [], "span": "1h", "live": True, "stacked": False}}, chart_id=False)
    c["propConfig"]["props.hideTagsWithoutHistory"] = {"binding": {
        "type": "property", "config": {"path": "view.custom.hideTagsWithoutHistory"}}}
    return {"custom": {"hideTagsWithoutHistory": None}, "params": {},
            "props": {"defaultSize": {"width": 1280, "height": 760}},
            "root": {"type": "ia.container.flex", "version": 0, "meta": {"name": "root"},
                     "props": {"direction": "column", "style": {"backgroundColor": "#fcfcfb"}},
                     "children": [header("PowerChart Ultra: tags without history, per chart (its configuration, listing,"
                                         " exists only while its e2e test runs)"), bar, c]}}


# The Trends page's quick ranges: the built-in twelve, two more, and an integrator's own shifts
# (see quickRanges in the README).
TREND_RANGES = json.load(open(os.path.join(os.path.dirname(__file__), '..', '..', 'common', 'src', 'main', 'resources',
                                           'powerchartultra.quickranges.json'))) + [
    {"label": "Today", "from": "now/d", "to": "now/d"},
    {"label": "Last 1 year", "from": "now-1y", "to": "now"},
    {"label": "Early shift today", "from": "now/d+6h", "to": "now/d+14h"},
    {"label": "Production day, yesterday", "from": "now-1d/d+6h", "to": "now/d+6h"},
]

views = {
    "Trends": view("PowerChart Ultra", chart({
        "configuration": "default",
        "chartUrl": "/trends/{chartId}",
        "newChartUrl": "/trends",
        "initial": {"pens": [{"path": "[default]PowerChartDemo/Line1/Flow"},
                             {"path": "[default]PowerChartDemo/Line1/Pressure"}],
                    "span": "8h", "live": True, "stacked": False},
        "quickRanges": TREND_RANGES,
        "boundPens": [], "annotations": [],
    }, bound=True), {"chartId": ""}),
    "Timescale": view("PowerChart Ultra: TimescaleDB historian", chart({
        "configuration": "timescale",
        "chartUrl": "/timescale/{chartId}",
        "newChartUrl": "/timescale",
        "urlKey": "tc",
        "liveDelivery": "responsive",
        "initial": {"pens": [{"path": "[default]PowerChartTimescale/Line1/Flow"},
                             {"path": "[default]PowerChartTimescale/Tank/Level"}],
                    "span": "1d", "live": True, "stacked": False},
    }), {"chartId": ""}),
    "Dark": dark_page(),
    "Dashboard": dashboard(),
    "Batches": view("PowerChart Ultra: compared with earlier batches", batches_chart()),
    "Runs": runs_page(),
    "Restricted": view("PowerChart Ultra: restricted configuration", chart({
        "configuration": "restricted",
        "chartUrl": "",
        "newChartUrl": "",
        "initial": {"pens": [{"path": "[default]PowerChartDemo/Line1/Flow"}], "span": "1h", "live": True,
                    "stacked": False},
    }, chart_id=False)),
    "Sync": sync_page(),
    "SyncTile": sync_tile_view(),
    "TwoCharts": two_charts_page(),
    # (Limited to Themed: views only the e2e suite uses, left out of the release's sample ZIP by
    # ops/sample-zip.py, which names them.)
    "Limited": limited_page(),
    "OwnRange": own_range_page(),
    "Pinned": pinned_page(),
    "Switch": switch_page(),
    "Listing": listing_page(),
    "Pair": pair_page(),
    "Late": late_page(),
    "LongText": long_text_page(),
    "Themed": themed_page(),
    "Steps": steps_page(),
    # The line 2 pump's status beside its flow: add a condition on it (Running) for Chain View and Capsule Time.
    "Pump": view("PowerChart Ultra: pump runs", chart({
        "configuration": "default",
        "chartUrl": "/pump/{chartId}",
        "newChartUrl": "/pump",
        "urlKey": "pump",
        "initial": {"pens": [{"path": "[default]PowerChartDemo/Line2/Flow"},
                             {"path": "[default]PowerChartDemo/Line2/PumpStatus"}],
                    "span": "2d", "live": True, "stacked": False},
    }), {"chartId": ""}),
    "Overview": view("PowerChart Ultra: fixed overview trend", chart({
        "configuration": "default",
        "chartUrl": "",
        "newChartUrl": "",
        "urlState": False,
        "readOnly": True,
        "panel": {"open": False, "width": 320},
        "initial": {"pens": [{"path": "[default]PowerChartDemo/Tank/Level"},
                             {"path": "[default]PowerChartDemo/Line1/Temperature"},
                             {"path": "[default]PowerChartDemo/Line1/PumpRunning"},
                             {"path": "[default]PowerChartDemo/Line1/Mode"}],
                    "span": "1d", "live": True, "stacked": True},
    }, chart_id=False)),
}

for name, v in views.items():
    write(os.path.join(ROOT, 'views', name, 'view.json'), v)
    write(os.path.join(ROOT, 'views', name, 'resource.json'), RESOURCE)

pages = {"pages": {
    "/": {"title": "Trends", "viewPath": "Trends"},
    "/trends": {"title": "Trends", "viewPath": "Trends"},
    "/trends/:chartId": {"title": "Trend", "viewPath": "Trends"},
    "/restricted": {"title": "Restricted", "viewPath": "Restricted"},
    "/timescale": {"title": "Timescale", "viewPath": "Timescale"},
    "/timescale/:chartId": {"title": "Timescale trend", "viewPath": "Timescale"},
    "/dark": {"title": "Dark", "viewPath": "Dark"},
    "/dark/:chartId": {"title": "Dark trend", "viewPath": "Dark"},
    "/dashboard": {"title": "Dashboard", "viewPath": "Dashboard"},
    "/overview": {"title": "Overview", "viewPath": "Overview"},
    "/batches": {"title": "Batches", "viewPath": "Batches"},
    "/pump": {"title": "Pump runs", "viewPath": "Pump"},
    "/pump/:chartId": {"title": "Pump runs", "viewPath": "Pump"},
    "/runs": {"title": "Pump runs from a list", "viewPath": "Runs"},
    "/sync": {"title": "Synchronised charts", "viewPath": "Sync"},
    "/twocharts": {"title": "Two charts", "viewPath": "TwoCharts"},
    "/limited": {"title": "Limited range", "viewPath": "Limited"},
    "/ownrange": {"title": "Own range", "viewPath": "OwnRange"},
    "/pinned": {"title": "Pinned", "viewPath": "Pinned"},
    "/pinned/:chartId": {"title": "Pinned trend", "viewPath": "Pinned"},
    "/switch": {"title": "Switching configuration", "viewPath": "Switch"},
    "/switch/:chartId": {"title": "Switching configuration", "viewPath": "Switch"},
    "/listing": {"title": "Tags without history", "viewPath": "Listing"},
    "/pair": {"title": "Two charts, two keys", "viewPath": "Pair"},
    "/pair/:chartId": {"title": "Two charts, two keys", "viewPath": "Pair"},
    "/late": {"title": "Late chartId", "viewPath": "Late"},
    "/longtext": {"title": "Long text values", "viewPath": "LongText"},
    "/themed": {"title": "Colours from the style", "viewPath": "Themed"},
    "/steps": {"title": "Step lines", "viewPath": "Steps"},
    "/late/:chartId": {"title": "Late chartId", "viewPath": "Late"},
}, "sharedDocks": {}}
write(os.path.join(ROOT, 'page-config', 'config.json'), pages)
write(os.path.join(ROOT, 'page-config', 'resource.json'),
      {"scope": "G", "version": 1, "restricted": False, "overridable": True, "files": ["config.json"], "attributes": {}})
general = {
    "updateMode": "Instant",
    "updateMessage": "This project has been changed. Please save your work, this session will automatically update in {timeLeft} seconds.",
    "updateTimeout": 30,
    "locale": "Browser",
    # Null: sessions sign in through the project's identity provider (ignition/global-props: "default",
    # the gateway's internal one with the demo users alice, bob and carol).
    "idp": None,
    "timezone": "Gateway Timezone",
    "desktopPageTimeoutSeconds": 600,
    "mobilePageTimeoutSeconds": 600,
    "hideFromLaunchListings": False,
    "thumbnailPath": "",
    "sessionClosedMessage": "This Perspective session has been closed.",
    "pageClosedMessage": "This Perspective page has been closed.",
    "loggedOutMessage": "You are now signed out of your Perspective session."
}
write(os.path.join(ROOT, 'general-properties', 'data.bin'), general)
write(os.path.join(ROOT, 'general-properties', 'resource.json'),
      {"scope": "G", "version": 1, "restricted": False, "overridable": True, "files": ["data.bin"], "attributes": {}})
print('views written')
