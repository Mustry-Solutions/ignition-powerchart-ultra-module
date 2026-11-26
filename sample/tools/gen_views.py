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
    return {"type": "ia.container.flex", "version": 0, "meta": {"name": "header"},
            "position": {"shrink": 0, "basis": "44px"},
            "props": {"direction": "row", "alignItems": "center",
                      "style": {"padding": "0 12px", "borderBottom": "1px solid #e0dfd9", "gap": "10px",
                                "backgroundColor": "#ffffff"}},
            "children": [
                label("title", title, style={"fontSize": "16px", "fontWeight": "600"}),
                link("trends", "Trends", "/trends"),
                link("overview", "Overview", "/overview"),
                link("restricted", "Restricted", "/restricted"),
                link("timescale", "Timescale", "/timescale"),
                link("dashboard", "Dashboard", "/dashboard"),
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
    def row(name, children):
        return {"type": "ia.container.flex", "version": 0, "meta": {"name": name}, "position": {"grow": 1, "basis": "0px"},
                "props": {"direction": "row", "style": {"gap": "12px"}}, "children": children}
    grid = {"type": "ia.container.flex", "version": 0, "meta": {"name": "grid"}, "position": {"grow": 1, "basis": "400px"},
            "props": {"direction": "column", "style": {"gap": "12px", "padding": "12px"}},
            "children": [
                row("top", [
                    dashboard_tile("flow", ["[default]PowerChartDemo/Line1/Flow", "[default]PowerChartDemo/Line2/Flow"], "1h"),
                    dashboard_tile("level", ["[default]PowerChartDemo/Tank/Level"], "8h")]),
                row("bottom", [
                    dashboard_tile("pressure", ["[default]PowerChartDemo/Line1/Pressure",
                                                "[default]PowerChartDemo/Line1/Temperature"], "1d"),
                    dashboard_tile("pump", ["[default]PowerChartDemo/Line1/PumpRunning",
                                            "[default]PowerChartDemo/Line1/Mode"], "1d")])]}
    return {"custom": {}, "params": {}, "propConfig": {},
            "props": {"defaultSize": {"width": 1280, "height": 760}},
            "root": {"type": "ia.container.flex", "version": 0, "meta": {"name": "root"},
                     "props": {"direction": "column", "style": {"backgroundColor": "#f4f4f2"}},
                     "children": [header("PowerChart Ultra: clean charts on a dashboard"), grid]}}


def view(title, chart_component, params=None):
    return {"custom": {}, "params": params or {},
            "propConfig": {"params.chartId": {"paramDirection": "input", "persistent": True}} if params else {},
            "props": {"defaultSize": {"width": 1280, "height": 760}},
            "root": {"type": "ia.container.flex", "version": 0, "meta": {"name": "root"},
                     "props": {"direction": "column", "style": {"backgroundColor": "#fcfcfb"}},
                     "children": [header(title), chart_component]}}


views = {
    "Trends": view("PowerChart Ultra", chart({
        "configuration": "default",
        "chartUrl": "/trends/{chartId}",
        "newChartUrl": "/trends",
        "initial": {"pens": [{"path": "[default]PowerChartDemo/Line1/Flow"},
                             {"path": "[default]PowerChartDemo/Line1/Pressure"}],
                    "span": "8h", "live": True, "stacked": False},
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
