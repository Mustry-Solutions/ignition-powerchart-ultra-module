package com.mustrysolutions.powerchartultra.gateway.charts;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;

/**
 * Where a chart table is, as a key that names nothing (package-private: {@link ChartOpens}'): the database a
 * connection is on, from its JDBC URL brought to one form ({@link #normalUrl}: the scheme, the hosts in
 * lower case with their ports, the default one written out where it is known, and the database; never a
 * user, a password or any other option), its catalog and its schema, kept only as a SHA-256 hash
 * ({@link #database}); a table on it the hash of that and the table's name ({@link #table}). So no password
 * in a URL reaches memory beyond the read, the opens lost's file or the log, and a connection whose options
 * changed (an application name, a timeout) still reaches the same table under the same key.
 */
final class TableIdentity {

    private TableIdentity() {
    }

    /** The default ports of the drivers whose URLs name a host without one. */
    private static final Map<String, Integer> DEFAULT_PORTS = Map.of(
        "postgresql", 5432, "mysql", 3306, "mariadb", 3306, "sqlserver", 1433, "jtds:sqlserver", 1433,
        "oracle:thin", 1521, "db2", 50000, "h2:tcp", 9092, "h2:ssl", 9092);

    /** The options a SQL Server URL names its database by (the rest are left out). */
    private static final List<String> SQLSERVER_DATABASE = List.of("databasename", "database");

    /**
     * Which database {@code c} is on, as a key: the hash of its URL ({@link #normalUrl}), catalog and schema
     * (each as far as the driver says), the same for every connection to it.
     */
    static String database(Connection c) {
        StringBuilder id = new StringBuilder();
        try {
            id.append(normalUrl(c.getMetaData().getURL()));
        } catch (SQLException | RuntimeException e) {
            id.append('?');
        }
        try {
            id.append('\u0000').append(c.getCatalog());
        } catch (SQLException | RuntimeException e) {
            id.append("\u0000?");
        }
        try {
            id.append('\u0000').append(c.getSchema());
        } catch (SQLException | RuntimeException | AbstractMethodError e) {
            id.append("\u0000?");
        }
        return "d:" + sha256(id.toString());
    }

    /** Table {@code name} on {@code database} ({@link #database}), as a key. */
    static String table(String database, String name) {
        return "t:" + sha256(database + '\u0000' + name);
    }

    /**
     * A JDBC URL in one form: the scheme in lower case; for a URL with hosts (after {@code //}, or Oracle's
     * {@code @}), its hosts in lower case, each with its port (the driver's default written out where it is
     * known) and the database it names, with no user, password, query or option; for SQL Server the host,
     * instance and port and the database its options name; for any other (a file database, H2, SQLite) the
     * URL up to its first option ({@code ;} or {@code ?}). Null for null.
     */
    static String normalUrl(String url) {
        if (url == null) {
            return null;
        }
        String u = url.trim();
        String lower = u.toLowerCase(Locale.ROOT);
        if (!lower.startsWith("jdbc:")) {
            return cut(u, ";?");
        }
        if (lower.startsWith("jdbc:sqlserver://") || lower.startsWith("jdbc:jtds:sqlserver://")) {
            return sqlServer(u, lower);
        }
        if (lower.startsWith("jdbc:oracle:")) {
            return oracle(u, lower);
        }
        int hosts = lower.indexOf("://");
        if (hosts < 0) {
            // (A file or memory database: its path or name is the database, the options after it are not.)
            int scheme = lower.indexOf(':', 5);
            String sub = scheme < 0 ? lower : lower.substring(0, scheme);
            return sub + cut(u.substring(sub.length()), ";?");
        }
        String scheme = lower.substring(5, hosts);
        String rest = u.substring(hosts + 3);
        int end = firstOutside(rest, "/?;");
        String authority = end < 0 ? rest : rest.substring(0, end);
        String path = end < 0 || rest.charAt(end) != '/' ? "" : cut(rest.substring(end + 1), "?;");
        return "jdbc:" + scheme + "://" + hosts(authority, DEFAULT_PORTS.get(scheme)) + "/" + path;
    }

    /**
     * {@code host[:port]} entries separated by commas, without a user, in lower case, each with its port; an
     * entry of key=value pairs ({@code address=(host=a)(port=1)(key=value)} or {@code (host=a,port=1,key=value)})
     * by its host and port alone ({@link #descriptor}).
     */
    private static String hosts(String authority, Integer defaultPort) {
        int at = authority.lastIndexOf('@');
        String list = at < 0 || authority.indexOf('(') >= 0 ? authority : authority.substring(at + 1);
        List<String> out = new ArrayList<>();
        for (String h : topLevel(list)) {
            String host = h.trim().toLowerCase(Locale.ROOT);
            if (host.isEmpty()) {
                continue;
            }
            if (host.indexOf('(') >= 0) {
                // ((host=a,port=1,...) is the same as (host=a)(port=1)(...).)
                String pairs = host.startsWith("(") && host.indexOf('(', 1) < 0
                    ? "(" + String.join(")(", host.substring(1, host.lastIndexOf(')')).split(",")) + ")"
                    : host.substring(host.indexOf('('));
                out.add(descriptor("(entry=" + pairs + ")", defaultPort));
                continue;
            }
            boolean bracketed = host.startsWith("[");
            int colon = bracketed ? host.indexOf("]:") + 1 : host.lastIndexOf(':');
            if ((colon <= 0) && defaultPort != null) {
                host = host + ":" + defaultPort;
            }
            out.add(host);
        }
        return String.join(",", out);
    }

    /**
     * {@code jdbc:sqlserver://host[\instance][:port][;option=value]...}: the database among its options, and the
     * server by them ({@code serverName}, {@code instanceName}, {@code portNumber}) where the URL names none.
     */
    private static String sqlServer(String u, String lower) {
        int hosts = lower.indexOf("://");
        String scheme = lower.substring(5, hosts);
        String rest = u.substring(hosts + 3);
        int semi = rest.indexOf(';');
        String host = (semi < 0 ? rest : rest.substring(0, semi)).trim().toLowerCase(Locale.ROOT);
        String database = "";
        String server = "";
        String instance = "";
        String port = "";
        if (semi >= 0) {
            for (String option : rest.substring(semi + 1).split(";")) {
                int eq = option.indexOf('=');
                if (eq <= 0) {
                    continue;
                }
                String key = option.substring(0, eq).trim().toLowerCase(Locale.ROOT);
                String value = option.substring(eq + 1).trim();
                if (SQLSERVER_DATABASE.contains(key)) {
                    database = value;
                } else if (key.equals("servername") || key.equals("server")) {
                    server = value.toLowerCase(Locale.ROOT);
                } else if (key.equals("instancename")) {
                    instance = value.toLowerCase(Locale.ROOT);
                } else if (key.equals("portnumber") || key.equals("port")) {
                    port = value;
                }
            }
        }
        int slash = host.indexOf('/');
        if (slash >= 0) {
            host = host.substring(0, slash);
        }
        if (host.isEmpty() && !server.isEmpty()) {
            // (The server named by its options alone: the same as in the URL's own place.)
            host = server + (instance.isEmpty() ? "" : "\\" + instance) + (port.isEmpty() ? "" : ":" + port);
        } else if (!host.isEmpty() && !port.isEmpty() && host.lastIndexOf(':') < 0) {
            host = host + ":" + port;
        }
        if (!host.isEmpty() && host.lastIndexOf(':') < 0) {
            host = host + ":" + DEFAULT_PORTS.get(scheme);
        }
        return "jdbc:" + scheme + "://" + host + "/" + database;
    }

    /**
     * Oracle's {@code jdbc:oracle:thin:[user/password]@host:port:sid}, {@code @//host:port/service} or
     * {@code @(DESCRIPTION=...)}: what follows the {@code @} (no user, no password), hosts in lower case.
     */
    private static String oracle(String u, String lower) {
        int at = u.lastIndexOf('@');
        int colon = lower.indexOf(':', "jdbc:oracle:".length());
        String scheme = colon < 0 ? lower : lower.substring(0, colon);
        if (at < 0) {
            return scheme;
        }
        String target = u.substring(at + 1).trim();
        if (target.startsWith("(")) {
            // (A descriptor: only what names the database, never a timeout, a retry or another option.)
            return scheme + ":@" + descriptor(target, 1521);
        }
        String t = cut(target, "?");
        if (t.startsWith("//")) {
            int slash = t.indexOf('/', 2);
            String host = slash < 0 ? t.substring(2) : t.substring(2, slash);
            String service = slash < 0 ? "" : t.substring(slash + 1);
            return scheme + ":@//" + hosts(host, 1521) + "/" + service;
        }
        String[] parts = t.split(":");
        if (parts.length == 3) {
            return scheme + ":@" + parts[0].toLowerCase(Locale.ROOT) + ":" + parts[1] + ":" + parts[2];
        }
        if (parts.length == 2) {
            return scheme + ":@" + parts[0].toLowerCase(Locale.ROOT) + ":1521:" + parts[1];
        }
        return scheme + ":@" + t.toLowerCase(Locale.ROOT);
    }

    /** The keys of a descriptor that name the database it reaches (besides each address's host and port). */
    private static final Set<String> DESCRIPTOR_NAMES = Set.of("service_name", "sid", "instance_name", "global_name");

    /**
     * A key=value descriptor ({@code (DESCRIPTION=(ADDRESS_LIST=(ADDRESS=(PROTOCOL=TCP)(HOST=a)(PORT=1521)))
     * (CONNECT_DATA=(SERVICE_NAME=s)))}) by what names the database alone: each address's host and port (the
     * default written out), in one order, and its {@link #DESCRIPTOR_NAMES}, in lower case and without white
     * space. A timeout, a retry count, a protocol, a load balance or any other option is left out, so a
     * change of one keeps the key. Text that is not such a descriptor gives what could be read of it.
     */
    static String descriptor(String text, int defaultPort) {
        String d = text.replaceAll("\\s+", "").toLowerCase(Locale.ROOT);
        TreeSet<String> addresses = new TreeSet<>();
        TreeMap<String, String> names = new TreeMap<>();
        Deque<Map<String, String>> open = new ArrayDeque<>();
        int i = 0;
        while (i < d.length()) {
            char ch = d.charAt(i);
            if (ch == '(') {
                int eq = d.indexOf('=', i);
                if (eq < 0) {
                    break;
                }
                String key = d.substring(i + 1, eq);
                i = eq + 1;
                if (i < d.length() && d.charAt(i) == '(') {
                    // (A node of nodes: its own pairs gathered until its ')'.)
                    open.push(new HashMap<>());
                    continue;
                }
                int close = d.indexOf(')', i);
                if (close < 0) {
                    break;
                }
                String value = d.substring(i, close);
                if (!open.isEmpty()) {
                    open.peek().put(key, value);
                }
                if (DESCRIPTOR_NAMES.contains(key)) {
                    names.put(key, value);
                }
                i = close + 1;
            } else {
                if (ch == ')') {
                    Map<String, String> node = open.poll();
                    if (node != null && node.containsKey("host")) {
                        addresses.add(node.get("host") + ":" + node.getOrDefault("port", String.valueOf(defaultPort)));
                    }
                }
                i++;
            }
        }
        StringBuilder out = new StringBuilder(String.join(",", addresses));
        names.forEach((k, v) -> out.append(';').append(k).append('=').append(v));
        return out.toString();
    }

    /** {@code s} split at the commas outside parentheses. */
    private static List<String> topLevel(String s) {
        List<String> out = new ArrayList<>();
        int depth = 0;
        int from = 0;
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            if (ch == '(') {
                depth++;
            } else if (ch == ')') {
                depth = Math.max(0, depth - 1);
            } else if (ch == ',' && depth == 0) {
                out.add(s.substring(from, i));
                from = i + 1;
            }
        }
        out.add(s.substring(from));
        return out;
    }

    /** {@code s} up to the first of {@code chars}. */
    private static String cut(String s, String chars) {
        int i = firstOf(s, chars);
        return i < 0 ? s : s.substring(0, i);
    }

    /** The first of {@code chars} in {@code s} outside parentheses, or -1. */
    private static int firstOutside(String s, String chars) {
        int depth = 0;
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            if (ch == '(') {
                depth++;
            } else if (ch == ')') {
                depth = Math.max(0, depth - 1);
            } else if (depth == 0 && chars.indexOf(ch) >= 0) {
                return i;
            }
        }
        return -1;
    }

    private static int firstOf(String s, String chars) {
        for (int i = 0; i < s.length(); i++) {
            if (chars.indexOf(s.charAt(i)) >= 0) {
                return i;
            }
        }
        return -1;
    }

    static String sha256(String text) {
        try {
            return HexFormat.of().formatHex(
                MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
