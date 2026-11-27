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


def link(name, text, url):
    return {"type": "ia.navigation.link", "version": 0, "meta": {"name": name},
            "props": {"text": text, "url": url, "style": {"fontSize": "13px", "marginLeft": "12px"}},
            "position": {"shrink": 0}}


def header(title):
    user_expr = ("if({session.props.auth.authenticated}, 'Signed in as ' + {session.props.auth.user.userName},"
                 " 'Not signed in')")
    # Wraps on a phone: the links go to a second line instead of off the screen.
    return {"type": "ia.container.flex", "version": 0, "meta": {"name": "header"},
            "position": {"shrink": 0, "basis": "auto"},
            "props": {"direction": "row", "alignItems": "center", "wrap": "wrap",
                      "style": {"padding": "6px 12px", "borderBottom": "1px solid #e0dfd9", "gap": "4px 12px",
                                "backgroundColor": "#ffffff", "minHeight": "44px"}},
            "children": [
                label("title", title, style={"fontSize": "16px", "fontWeight": "600"}),
                link("trends", "Trends", "/trends"),
                link("overview", "Overview", "/overview"),
                link("restricted", "Restricted", "/restricted"),
                link("timescale", "Timescale", "/timescale"),
                link("dashboard", "Dashboard", "/dashboard"),
                link("batches", "Batches", "/batches"),
                {"type": "ia.container.flex", "version": 0, "meta": {"name": "spacer"}, "position": {"grow": 1},
                 "props": {}},
                label("user", binding={"type": "expr", "config": {"expression": user_expr}},
                      style={"fontSize": "12px", "color": "#52514e"}),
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


def view(title, chart_component, params=None):
    return {"custom": {}, "params": params or {},
            "propConfig": {"params.chartId": {"paramDirection": "input", "persistent": True}} if params else {},
            "props": {"defaultSize": {"width": 1280, "height": 760}},
            "root": {"type": "ia.container.flex", "version": 0, "meta": {"name": "root"},
                     "props": {"direction": "column", "style": {"backgroundColor": "#fcfcfb"}},
                     "children": [header(title), chart_component]}}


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
        "initial": {"pens": [{"path": "[default]PowerChartTimescale/Line1/Flow"},
                             {"path": "[default]PowerChartTimescale/Tank/Level"}],
                    "span": "1d", "live": True, "stacked": False},
    }), {"chartId": ""}),
    "Dashboard": dashboard(),
    "Batches": view("PowerChart Ultra: compared with earlier batches", batches_chart()),
    "Restricted": view("PowerChart Ultra: restricted configuration", chart({
        "configuration": "restricted",
        "chartUrl": "",
        "newChartUrl": "",
        "initial": {"pens": [{"path": "[default]PowerChartDemo/Line1/Flow"}], "span": "1h", "live": True,
                    "stacked": False},
    }, chart_id=False)),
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
    "/dashboard": {"title": "Dashboard", "viewPath": "Dashboard"},
    "/overview": {"title": "Overview", "viewPath": "Overview"},
    "/batches": {"title": "Batches", "viewPath": "Batches"},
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
