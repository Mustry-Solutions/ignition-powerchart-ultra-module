"""
Demo data for the PowerChart Ultra sample project. setup() runs from a gateway timer
and is idempotent: it creates demo users and roles, demo tags with history on the
Core historian, and backfills 30 days of history, then logs "PowerChart demo ready".

It does all that only on a gateway started with the environment variable
PCU_DEMO=1 (the dev stack in this repository): the demo users have a published
password, so a gateway that merely imports the sample project gets none of them.

setupExtras() then adds a tag only the Operator role may read ([default]PowerChartDemo/Secure/Dose,
by its Ignition read permissions: alice may, bob and carol may not), gives demo tags limits (engineering ranges and alarms with setpoints, which
the chart shows as a pen's HiHi, Hi, Lo and LoLo), writes a few notes through
system.historian.storeAnnotations and, on a gateway with the Mustry TimescaleDB historian, the same
demo tags with history there.

labPens() and batchNotes() feed the bound-pen and annotation examples from the
PostgreSQL tables in ops/db/init.sql (database connection "powerchart").
"""
import math
import java.lang
from com.inductiveautomation.ignition.common.model.values import QualityCode
import random

LOG = system.util.getLogger("PowerChartDemo")
ROOT = "[default]PowerChartDemo"
DONE = "[default]_PowerChartDemoSetup"
VERSION = 4
PASSWORD = "Trend-Demo-2026"
USERS = [
	("alice", "Alice", "Peeters", ["Operator"]),
	("bob", "Bob", "Janssens", ["Engineer"]),
	("carol", "Carol", "Maes", ["Engineer", "Lead"]),
]
DAYS = 30


def _wave(t, period_h, phase=0.0):
	return math.sin(2 * math.pi * (t / 3600000.0 / period_h) + phase)


def flow(t, line):
	base = 120.0 if line == 1 else 85.0
	return base + 18 * _wave(t, 24, line) + 6 * _wave(t, 3.1, 0.5 * line) + 2.5 * _wave(t, 0.41, line * 1.7)


def pressure(t, line):
	return 3.2 + 0.0055 * flow(t, line) + 0.15 * _wave(t, 1.3, line)


def temperature(t):
	return 62 + 4 * _wave(t, 24, 2.2) + 1.2 * _wave(t, 5.5)


def level(t):
	return 62 + 26 * _wave(t, 7.3, 0.8) + 3 * _wave(t, 0.9)


def mode(t):
	h = int(t / 3600000) % 24
	if h in (6, 18):
		return "Cleaning"
	if h in (2, 3):
		return "Manual"
	return "Auto"


def running(t):
	return mode(t) != "Cleaning"


# The line 2 pump's status by the half hour of the day (UTC, as the tag's expression reads the
# gateway's clock): runs of 1.5 to 6 hours and stops of half an hour to 2.5 hours, for conditions,
# Chain View and Capsule Time.
PUMP_SLOTS = "RRRRRS" "RRRRRRRRRSS" "RRRS" "RRRRRRRRRRRRSSS" "RRRRRRRSSSSS"


def pump_status(t):
	return "Running" if PUMP_SLOTS[int(t / 1800000) % 48] == "R" else "Stopped"


# The line 1 flow set point by the four hours (UTC, from the clock's milliseconds as the tag's
# expression reads them): a number that holds until it is changed, stored with deadband style
# Discrete, so a new pen of it starts as a step line.
SETPOINTS = (110.0, 120.0, 130.0, 125.0, 120.0, 115.0)


def flow_setpoint(t):
	return SETPOINTS[int(t / 14400000) % 6]


def _setpoint_tag():
	block = "toInt(floor(toMillis(now(5000)) / 14400000.0)) % 6"
	return {"name": "FlowSetpoint", "tagType": "AtomicTag", "valueSource": "expr", "dataType": "Float8",
		"historyEnabled": True, "historyProvider": "Core", "historicalDeadbandStyle": "Discrete", "historicalDeadband": 0.0,
		"expression": "case(%s, %s, %s)" % (block, ", ".join("%d, %s" % (i, v) for i, v in enumerate(SETPOINTS[:-1])), SETPOINTS[-1]),
		"engUnit": u"m\u00b3/h", "formatString": "#,##0.0", "tooltip": "Line 1 flow set point"}


def _pump_tag():
	slot = "getHour24(now(5000))*2 + if(getMinute(now(5000)) >= 30, 1, 0)"
	return {"name": "PumpStatus", "tagType": "AtomicTag", "valueSource": "expr", "dataType": "String",
		"historyEnabled": True, "historyProvider": "Core", "historicalDeadbandStyle": "Discrete", "historicalDeadband": 0.0,
		"expression": "if(substring('%s', %s, %s + 1) = 'R', 'Running', 'Stopped')" % (PUMP_SLOTS, slot, slot),
		"tooltip": "Line 2 pump P-201 status"}


def _expr_flow(line):
	base = 120.0 if line == 1 else 85.0
	return ("%s + 18*sin(2*3.141592653589793*(toMillis(now(1000))/3600000.0/24) + %d)"
		" + 6*sin(2*3.141592653589793*(toMillis(now(1000))/3600000.0/3.1) + %s)"
		" + 2.5*sin(2*3.141592653589793*(toMillis(now(1000))/3600000.0/0.41) + %s)") % (base, line, 0.5 * line, line * 1.7)


# The demo's analog tags store a value a minute, the rate of their backfilled history: a sum of
# stored values over an hour is then the same for the hour running as for the hours before it.
# (The step tags store each change, as their history does.) They are analog: deadband style Auto,
# which Ignition takes as Analog for a float; the step tags are Discrete.
PER_MINUTE = {"sampleMode": "Periodic", "historySampleRate": 1, "historySampleRateUnits": "MIN",
	"historicalDeadbandStyle": "Auto"}
RATE_DONE = "[default]_PowerChartDemoRate"


def _tags():
	common = {"historyEnabled": True, "historyProvider": "Core", "historicalDeadbandStyle": "Discrete",
		"historicalDeadband": 0.0}
	analog = dict(common, **PER_MINUTE)
	tags = []
	for line in (1, 2):
		folder = []
		f = dict(analog, name="Flow", tagType="AtomicTag", valueSource="expr", dataType="Float8",
			expression=_expr_flow(line), engUnit=u"m\u00b3/h", formatString="#,##0.0",
			tooltip="Line %d outlet flow" % line, documentation="Flow meter FT-%d01 on the line outlet" % line)
		p = dict(analog, name="Pressure", tagType="AtomicTag", valueSource="expr", dataType="Float8",
			expression="3.2 + 0.0055*{[.]Flow} + 0.15*sin(2*3.141592653589793*(toMillis(now(1000))/3600000.0/1.3) + %d)" % line,
			engUnit="bar", formatString="0.00", tooltip="Line %d discharge pressure" % line)
		folder.extend([f, p])
		if line == 1:
			folder.append(dict(analog, name="Temperature", tagType="AtomicTag", valueSource="expr", dataType="Float8",
				expression="62 + 4*sin(2*3.141592653589793*(toMillis(now(1000))/3600000.0/24) + 2.2)"
				" + 1.2*sin(2*3.141592653589793*(toMillis(now(1000))/3600000.0/5.5))",
				engUnit=u"\u00b0C", formatString="0.0", tooltip="Line 1 product temperature"))
			folder.append(dict(common, name="Mode", tagType="AtomicTag", valueSource="expr", dataType="String",
				expression="if(getHour24(now(5000)) = 6 || getHour24(now(5000)) = 18, 'Cleaning',"
				" if(getHour24(now(5000)) = 2 || getHour24(now(5000)) = 3, 'Manual', 'Auto'))",
				tooltip="Line 1 operating mode"))
			folder.append(dict(common, name="PumpRunning", tagType="AtomicTag", valueSource="expr", dataType="Boolean",
				expression="{[.]Mode} != 'Cleaning'", tooltip="Line 1 pump P-101 running"))
			folder.append(_setpoint_tag())
		if line == 2:
			folder.append(_pump_tag())
		tags.append({"name": "Line%d" % line, "tagType": "Folder", "tags": folder})
	tank = dict(analog, name="Level", tagType="AtomicTag", valueSource="expr", dataType="Float8",
		expression="62 + 26*sin(2*3.141592653589793*(toMillis(now(1000))/3600000.0/7.3) + 0.8)"
		" + 3*sin(2*3.141592653589793*(toMillis(now(1000))/3600000.0/0.9))",
		engUnit="%", formatString="0.0", tooltip="Buffer tank level",
		alarms=[{"name": "High level", "mode": "AboveValue", "setpointA": 82.0, "priority": "High",
			"label": "Tank level high"}])
	tags.append({"name": "Tank", "tagType": "Folder", "tags": [tank]})
	return tags


def _users():
	for role in ("Operator", "Engineer", "Lead"):
		try:
			system.user.addRole("default", role)
		except:
			pass
	for name, first, last, roles in USERS:
		if system.user.getUser("default", name) is not None:
			continue
		user = system.user.getNewUser("default", name)
		user.set("password", PASSWORD)
		user.set("firstname", first)
		user.set("lastname", last)
		user.addRoles(roles)
		resp = system.user.addUser("default", user)
		LOG.info("Demo user %s: %s" % (name, resp))


def _store(path, values, stamps, qualities):
	"""Stores points through the 8.3 historian API, in batches."""
	for i in range(0, len(values), 5000):
		n = len(values[i:i + 5000])
		result = system.historian.storeDataPoints([ROOT + "/" + path] * n, values[i:i + 5000], stamps[i:i + 5000],
			qualities[i:i + 5000])
		if not result.isGood():
			raise Exception("storing %s failed: %s" % (path, result))


def _backfill(end):
	start = end - DAYS * 86400000
	step = 60000
	good = QualityCode.Good.getCode()
	bad = QualityCode.Bad_Failure.getCode()
	# Path, value at t, measurement noise.
	analog = [
		("Line1/Flow", lambda t: flow(t, 1), 0.4), ("Line1/Pressure", lambda t: pressure(t, 1), 0.01),
		("Line1/Temperature", temperature, 0.08), ("Line2/Flow", lambda t: flow(t, 2), 0.4),
		("Line2/Pressure", lambda t: pressure(t, 2), 0.01), ("Tank/Level", level, 0.2),
	]
	# A two-hour sensor fault on Line 2 three days ago shows as bad quality: the flow stores
	# a bad sample every minute, the pressure one bad sample and then nothing (held).
	fault = (end - 3 * 86400000, end - 3 * 86400000 + 2 * 3600000)
	rnd = random.Random(42)
	for path, fn, noise in analog:
		values, qualities, stamps = [], [], []
		t = start
		held = False
		while t <= end:
			faulty = path.startswith("Line2") and fault[0] <= t < fault[1]
			value = fn(t) + rnd.gauss(0, noise)
			if faulty and path == "Line2/Pressure":
				# A lost connection: one bad sample, then nothing stored until it recovers.
				if held:
					t += step
					continue
				held = True
			values.append(value)
			qualities.append(bad if faulty else good)
			stamps.append(system.date.fromMillis(t))
			t += step
		_store(path, values, stamps, qualities)
	# Discrete tags: one point per change.
	for path, fn in (("Line1/Mode", mode), ("Line1/PumpRunning", running), ("Line2/PumpStatus", pump_status),
			("Line1/FlowSetpoint", flow_setpoint)):
		_store_changes(path, fn, start, end)


def _store_changes(path, fn, start, end):
	"""The history of a discrete tag from start to end: a point per change, looked at each minute."""
	good = QualityCode.Good.getCode()
	values, qualities, stamps = [], [], []
	last = None
	t = start
	while t < end:
		v = fn(t)
		if v != last:
			values.append(v)
			qualities.append(good)
			stamps.append(system.date.fromMillis(t))
			last = v
		t += 60000
	_store(path, values, stamps, qualities)


def setup():
	if java.lang.System.getenv("PCU_DEMO") != "1":
		return
	try:
		done = system.tag.readBlocking([DONE])[0]
		if done.quality.isGood() and done.value == VERSION:
			return
		_users()
		system.tag.configure("[default]", [{"name": "PowerChartDemo", "tagType": "Folder", "tags": _tags()},
			{"name": "_PowerChartDemoSetup", "tagType": "AtomicTag", "valueSource": "memory", "dataType": "Int4",
			"value": 0}], "o")
		# Up to now: the tags store their first value a minute after they are made, so the
		# history has no hole where the backfill meets what they store.
		now = system.date.toMillis(system.date.now())
		_backfill(now)
		# (The pump's status is made and backfilled with the other tags: made on its own later, the
		# Core historian could read its text history as numbers until the gateway restarted.)
		_mark(PUMP_DONE)
		_mark(STYLES_DONE)
		system.tag.writeBlocking([DONE], [VERSION])
		LOG.info("PowerChart demo ready")
	except Exception, e:
		LOG.warn("Demo setup failed, retrying: %s" % e)
	except java.lang.Throwable, t:
		LOG.warn("Demo setup failed, retrying: %s" % t)


# --- The second historian and historian notes ---------------------------------------
# The same kind of demo tags on the Mustry TimescaleDB historian (provider "Timescale"),
# for the sample project's /timescale page and configuration "timescale". Only on a
# gateway that has that module. And a few notes on both historians, written the way any
# script does it: system.historian.storeAnnotations. The chart shows them as notes.

TS_ROOT = "[default]PowerChartTimescale"
TS_MODULE = "com.mustrysolutions.timescaledb"
NOTES_DONE = "[default]_PowerChartDemoNotes"
TS_DONE = "[default]_PowerChartDemoTimescale"
LIMITS_DONE = "[default]_PowerChartDemoLimits"
PUMP_DONE = "[default]_PowerChartDemoPump"
SECURE_DONE = "[default]_PowerChartDemoSecure"
STYLES_DONE = "[default]_PowerChartDemoStyles"
# Read permissions: the Operator role only (alice), as Ignition's tag editor stores them.
OPERATORS_ONLY = {"type": "AnyOf", "securityLevels": [{"name": "Authenticated", "children": [
	{"name": "Roles", "children": [{"name": "Operator", "children": []}]}]}]}


def _limit_tags():
	"""
	Engineering ranges and alarms for pen limits, merged into the demo tags. The tank level has
	four alarms (Hi, HiHi, Lo, LoLo by their setpoints) and runs through all of them; the line 1
	temperature has one Outside Setpoints alarm, which gives a Lo and a Hi.
	"""
	level = {"name": "Level", "engLow": 0.0, "engHigh": 100.0, "alarms": [
		{"name": "High level", "mode": "AboveValue", "setpointA": 82.0, "priority": "High", "label": "Tank level high"},
		{"name": "High high level", "mode": "AboveValue", "setpointA": 88.0, "priority": "Critical",
			"label": "Tank level high high"},
		{"name": "Low level", "mode": "BelowValue", "setpointA": 42.0, "priority": "Medium", "label": "Tank level low"},
		{"name": "Low low level", "mode": "BelowValue", "setpointA": 36.0, "priority": "High", "label": "Tank level low low"}]}
	temperature = {"name": "Temperature", "engLow": 40.0, "engHigh": 80.0, "alarms": [
		{"name": "Out of band", "mode": "OutsideValues", "setpointA": 58.0, "setpointB": 66.0, "priority": "Medium",
			"label": "Product temperature out of band"}]}
	return [("Tank", level), ("Line1", temperature)]


def dose(t):
	return 4.0 + 0.6*math.sin(2*math.pi*(t/3600000.0/3.1))


def _secure(end):
	"""A tag whose read permissions only the Operator role meets, with two days of history and a note."""
	tag = dict(PER_MINUTE, name="Dose", tagType="AtomicTag", valueSource="expr", dataType="Float8",
		expression="4.0 + 0.6*sin(2*3.141592653589793*(toMillis(now(1000))/3600000.0/3.1))", engUnit="mg/l",
		formatString="0.00", tooltip="Dosing rate (operators only)", historyEnabled=True, historyProvider="Core",
		historicalDeadband=0.0, readPermissions=OPERATORS_ONLY)
	system.tag.configure(ROOT, [{"name": "Secure", "tagType": "Folder", "tags": [tag]}], "o")
	good = QualityCode.Good.getCode()
	values, qualities, stamps = [], [], []
	t = end - 2 * 86400000
	while t <= end:
		values.append(dose(t))
		qualities.append(good)
		stamps.append(system.date.fromMillis(t))
		t += 60000
	_store("Secure/Dose", values, stamps, qualities)
	system.historian.storeAnnotations([ROOT + "/Secure/Dose"], [system.date.fromMillis(end - 3 * 3600000)], [None],
		["note"], ["Dosing pump recalibrated"])


def _has_module(module_id):
	modules = system.util.getModules()
	columns = [c.lower() for c in modules.getColumnNames()]
	for row in range(modules.getRowCount()):
		values = dict(zip(columns, [modules.getValueAt(row, c) for c in range(modules.getColumnCount())]))
		if values.get("id") == module_id and str(values.get("state", "active")).upper() in ("ACTIVE", "RUNNING"):
			return True
	return False


def _done(path):
	value = system.tag.readBlocking([path])[0]
	return value.quality.isGood() and value.value == 1


def _mark(path):
	system.tag.configure("[default]", [{"name": path.split("]")[1], "tagType": "AtomicTag", "valueSource": "memory",
		"dataType": "Int4", "value": 1}], "o")


def _ts_tags():
	common = dict({"historyEnabled": True, "historyProvider": "Timescale", "historicalDeadband": 0.0}, **PER_MINUTE)
	line = dict(common, name="Flow", tagType="AtomicTag", valueSource="expr", dataType="Float8",
		expression=_expr_flow(1), engUnit=u"m³/h", formatString="#,##0.0", tooltip="Line 1 outlet flow (Timescale)")
	pressure = dict(common, name="Pressure", tagType="AtomicTag", valueSource="expr", dataType="Float8",
		expression="3.2 + 0.0055*{[.]Flow} + 0.15*sin(2*3.141592653589793*(toMillis(now(1000))/3600000.0/1.3) + 1)",
		engUnit="bar", formatString="0.00", tooltip="Line 1 discharge pressure (Timescale)")
	level = dict(common, name="Level", tagType="AtomicTag", valueSource="expr", dataType="Float8",
		expression="62 + 26*sin(2*3.141592653589793*(toMillis(now(1000))/3600000.0/7.3) + 0.8)",
		engUnit="%", formatString="0.0", tooltip="Buffer tank level (Timescale)")
	return [{"name": "Line1", "tagType": "Folder", "tags": [line, pressure]},
		{"name": "Tank", "tagType": "Folder", "tags": [level]}]


def _ts_backfill(end):
	start = end - DAYS * 86400000
	step = 60000
	good = QualityCode.Good.getCode()
	rnd = random.Random(7)
	for path, fn, noise in (("Line1/Flow", lambda t: flow(t, 1), 0.4),
			("Line1/Pressure", lambda t: pressure(t, 1), 0.01), ("Tank/Level", level, 0.2)):
		values, qualities, stamps = [], [], []
		t = start
		while t <= end:
			values.append(fn(t) + rnd.gauss(0, noise))
			qualities.append(good)
			stamps.append(system.date.fromMillis(t))
			t += step
		for i in range(0, len(values), 5000):
			n = len(values[i:i + 5000])
			result = system.historian.storeDataPoints([TS_ROOT + "/" + path] * n, values[i:i + 5000],
				stamps[i:i + 5000], qualities[i:i + 5000])
			if not result.isGood():
				raise Exception("storing %s on Timescale failed: %s" % (path, result))


def _notes(root, end):
	"""A few notes through the historian API, as an operator's script would write them."""
	day = 86400000
	paths = [root + "/Line1/Flow", root + "/Tank/Level", root + "/Line1/Flow"]
	starts = [system.date.fromMillis(end - 2 * day - 3 * 3600000), system.date.fromMillis(end - day - 5 * 3600000),
		system.date.fromMillis(end - 5 * 3600000)]
	ends = [None, system.date.fromMillis(end - day - 3 * 3600000), None]
	types = ["note", "range", "note"]
	data = ["Filter FT-101 replaced", "Tank cleaning (CIP)", "Flow set point raised to 125"]
	result = system.historian.storeAnnotations(paths, starts, ends, types, data)
	# One quality code for the whole call (a list on some versions).
	for r in (result if isinstance(result, (list, tuple)) else [result]):
		if hasattr(r, "isGood") and not r.isGood():
			LOG.warn("Storing demo notes under %s: %s" % (root, r))


def setupExtras():
	if java.lang.System.getenv("PCU_DEMO") != "1":
		return
	try:
		core = system.tag.readBlocking([DONE])[0]
		if not (core.quality.isGood() and core.value == VERSION):
			return
		now = system.date.toMillis(system.date.now()) - 60000
		if not _done(RATE_DONE):
			# (A gateway set up before the demo stored a value a minute: its tags get the rate too.)
			_mark(RATE_DONE)
			for folder, names in (("Line1", ("Flow", "Pressure", "Temperature")), ("Line2", ("Flow", "Pressure")), ("Tank", ("Level",))):
				system.tag.configure("%s/%s" % (ROOT, folder), [dict(PER_MINUTE, name=n) for n in names], "m")
			LOG.info("PowerChart demo history rate set")
		if not _done(LIMITS_DONE):
			_mark(LIMITS_DONE)
			for folder, tag in _limit_tags():
				system.tag.configure("%s/%s" % (ROOT, folder), [tag], "m")
			LOG.info("PowerChart demo limits ready")
		if not _done(SECURE_DONE):
			_mark(SECURE_DONE)
			_secure(now)
			LOG.info("PowerChart demo restricted tag ready")
		if not _done(PUMP_DONE):
			_mark(PUMP_DONE)
			system.tag.configure("%s/Line2" % ROOT, [_pump_tag()], "m")
			_store_changes("Line2/PumpStatus", pump_status, now - DAYS * 86400000, now)
			LOG.info("PowerChart demo pump status ready")
		if not _done(STYLES_DONE):
			# (A gateway set up before the analog tags were Auto and the set point was there.)
			_mark(STYLES_DONE)
			for folder, names in (("Line1", ("Flow", "Pressure", "Temperature")), ("Line2", ("Flow", "Pressure")),
					("Tank", ("Level",)), ("Secure", ("Dose",))):
				system.tag.configure("%s/%s" % (ROOT, folder), [{"name": n, "historicalDeadbandStyle": "Auto"} for n in names], "m")
			system.tag.configure("%s/Line1" % ROOT, [_setpoint_tag()], "m")
			_store_changes("Line1/FlowSetpoint", flow_setpoint, now - DAYS * 86400000, now)
			if _done(TS_DONE):
				for folder, names in (("Line1", ("Flow", "Pressure")), ("Tank", ("Level",))):
					system.tag.configure("%s/%s" % (TS_ROOT, folder), [{"name": n, "historicalDeadbandStyle": "Auto"} for n in names], "m")
			LOG.info("PowerChart demo deadband styles and flow set point ready")
		if not _done(NOTES_DONE):
			_mark(NOTES_DONE)
			_notes(ROOT, now)
			LOG.info("PowerChart demo notes ready")
		if not _done(TS_DONE):
			if not _has_module(TS_MODULE):
				return
			_mark(TS_DONE)
			system.tag.configure("[default]", [{"name": "PowerChartTimescale", "tagType": "Folder", "tags": _ts_tags()}], "o")
			_ts_backfill(system.date.toMillis(system.date.now()))
			_notes(TS_ROOT, now)
			LOG.info("PowerChart Timescale demo ready")
	except Exception, e:
		LOG.warn("Demo extras failed: %s" % e)
	except java.lang.Throwable, t:
		LOG.warn("Demo extras failed: %s" % t)


def _range(output):
	now = system.date.toMillis(system.date.now())
	# dataStart reaches back for a period comparison; start is the visible start.
	start = (output.get("dataStart") or output.get("start")) if output else 0
	end = output.get("end") if output else 0
	if not start or not end or end <= start:
		return now - 30 * 86400000, now
	# The range comes from the browser: keep it to what a chart here may show (366 days).
	if end - start > 366 * 86400000:
		start = end - 366 * 86400000
	# The values at the edges come from the last row before the range and the first after it
	# (see labPens), the same with or without a comparison.
	return start, end


def labPens(output):
	"""Bound pens from the lab_samples table: one pen per parameter, rows of t, v and q."""
	start, end = _range(output)
	# The last sample before the range too: the value the chart starts with.
	rows = list(system.db.runPrepQuery(
		"SELECT DISTINCT ON (parameter) sampled_at, parameter, value, approved FROM lab_samples "
		"WHERE sampled_at < ? ORDER BY parameter, sampled_at DESC",
		[system.date.fromMillis(long(start))], "powerchart"))
	rows += list(system.db.runPrepQuery(
		"SELECT sampled_at, parameter, value, approved FROM lab_samples "
		"WHERE sampled_at BETWEEN ? AND ? ORDER BY sampled_at",
		[system.date.fromMillis(long(start)), system.date.fromMillis(long(end))], "powerchart"))
	# And the first after it: the line runs to the right edge towards it.
	rows += list(system.db.runPrepQuery(
		"SELECT DISTINCT ON (parameter) sampled_at, parameter, value, approved FROM lab_samples "
		"WHERE sampled_at > ? ORDER BY parameter, sampled_at",
		[system.date.fromMillis(long(end))], "powerchart"))
	pens = {"pH": [], "Turbidity": []}
	for r in rows:
		pens.setdefault(r["parameter"], []).append({
			"t": system.date.toMillis(r["sampled_at"]),
			"v": r["value"],
			"q": 192 if r["approved"] else "Uncertain"})
	# A yield per finished batch, at its end (made up from the batch id), drawn as bars.
	yields = system.db.runPrepQuery(
		"SELECT ended_at, round((95 + abs(hashtext(batch_id)) % 40 / 10.0)::numeric, 1) AS yield FROM batches "
		"WHERE ended_at BETWEEN ? AND ? ORDER BY ended_at",
		[system.date.fromMillis(long(start)), system.date.fromMillis(long(end))], "powerchart")
	return [
		# start and end say which range the rows cover, so the chart knows when they lag.
		# limits: the pH spec (Lo and Hi) and the action limits (LoLo and HiHi), as a band and lines.
		{"id": "lab-ph", "name": "Lab pH", "unit": "pH", "format": "0.00", "color": "#6250d6", "visible": False,
			"start": long(start), "end": long(end), "data": pens["pH"],
			"limits": {"lolo": 6.8, "lo": 6.9, "hi": 7.3, "hihi": 7.4, "draw": "both"}},
		# The same rows as a dataset, the shape a query binding returns by default, its columns named
		# as in the table: the first column is the time, the next the value.
		{"id": "lab-turbidity", "name": "Lab turbidity", "unit": "NTU", "format": "0.00", "visible": False,
			"start": long(start), "end": long(end), "data": system.dataset.toDataSet(["sampled_at", "ntu"],
				[[system.date.fromMillis(r["t"]), r["v"]] for r in pens["Turbidity"]])},
		# The README's Batch yield: bars unless the chart shows it otherwise.
		{"id": "batch-yield", "name": "Batch yield", "unit": "%", "style": "bar", "visible": False,
			"start": long(start), "end": long(end),
			"data": [[system.date.toMillis(r["ended_at"]), float(r["yield"])] for r in yields]},
	]


def batchNotes(output):
	"""Bound annotations from the batches table."""
	start, end = _range(output)
	rows = system.db.runPrepQuery(
		"SELECT batch_id, started_at, ended_at FROM batches WHERE ended_at >= ? AND started_at <= ? ORDER BY started_at",
		[system.date.fromMillis(long(start)), system.date.fromMillis(long(end))], "powerchart")
	return [{"time": system.date.toMillis(r["started_at"]),
		"endTime": system.date.toMillis(r["ended_at"]) if r["ended_at"] else None,
		"text": "Batch " + r["batch_id"], "color": "#1baf7a"} for r in rows]


def earlierBatches(output, count=3):
	"""
	For compareTo: the starts of the batches before the one running at the chart's start,
	each moved by how far into that batch the chart starts, so every comparison begins at
	the same point in its batch as the chart does in the current one.
	"""
	start = output.get("start") if output else None
	if not start:
		return []
	rows = system.db.runPrepQuery(
		"SELECT started_at FROM batches WHERE started_at <= ? ORDER BY started_at DESC LIMIT ?",
		[system.date.fromMillis(long(start)), count + 1], "powerchart")
	if len(rows) < 2:
		return []
	into = long(start) - system.date.toMillis(rows[0]["started_at"])
	return [system.date.toMillis(r["started_at"]) + into for r in rows[1:]]


# The condition the runs page's buttons ask for (the chart adds it, with the pump's status hidden).
RUNNING = {"name": "Running", "expression": '{Status} = "Running"',
	"inputs": {"Status": "[default]PowerChartDemo/Line2/PumpStatus"}}


def _pump_runs(now, count, days=3):
	"""The pump's closed runs before now, newest first, as (start, end) in epoch ms (PUMP_SLOTS)."""
	slot = 1800000
	k = long(now) // slot
	limit = k - days * 48
	runs = []
	end = None
	stopped = False
	# Back from the slot under way: a run counts once a stop follows it.
	while k > limit and len(runs) < count:
		running = PUMP_SLOTS[int(k % 48)] == "R"
		if running and end is None and stopped:
			end = (k + 1) * slot
		if not running:
			if end is not None:
				runs.append((long((k + 1) * slot), long(end)))
				end = None
			stopped = True
		k -= 1
	return runs


def runView(which):
	"""
	The chart's view prop for the runs page: the latest closed run in Capsule Time against the
	latest earlier run of six hours (the golden run), or the last five runs in Chain View.
	"""
	if which == "chain":
		# (The runs as periods, so the range moves to them whatever range the chart showed before.)
		last = _pump_runs(system.date.toMillis(system.date.now()), 5)
		return {"mode": "chain", "condition": RUNNING,
			"periods": [{"start": r[0], "end": r[1]} for r in reversed(last)]}
	runs = _pump_runs(system.date.toMillis(system.date.now()), 12)
	if not runs:
		return {}
	golden = ([r for r in runs[1:] if r[1] - r[0] == 6 * 3600000] or [runs[-1]])[0]
	return {"mode": "capsule", "condition": RUNNING,
		"periods": [{"start": runs[0][0], "end": runs[0][1]}],
		"refs": [{"name": "Golden run", "start": golden[0], "end": golden[1]}]}
