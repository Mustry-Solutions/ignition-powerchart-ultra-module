package com.mustrysolutions.powerchartultra.gateway.charts;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Map;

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
        int end = firstOf(rest, "/?;");
        String authority = end < 0 ? rest : rest.substring(0, end);
        String path = end < 0 || rest.charAt(end) != '/' ? "" : cut(rest.substring(end + 1), "?;");
        return "jdbc:" + scheme + "://" + hosts(authority, DEFAULT_PORTS.get(scheme)) + "/" + path;
    }

    /** {@code host[:port]} entries separated by commas, without a user, in lower case, each with its port. */
    private static String hosts(String authority, Integer defaultPort) {
        int at = authority.lastIndexOf('@');
        String list = at < 0 ? authority : authority.substring(at + 1);
        List<String> out = new ArrayList<>();
        for (String h : list.split(",")) {
            String host = h.trim().toLowerCase(Locale.ROOT);
            if (host.isEmpty()) {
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

    /** {@code jdbc:sqlserver://host[\instance][:port][;option=value]...}: the database among its options. */
    private static String sqlServer(String u, String lower) {
        int hosts = lower.indexOf("://");
        String scheme = lower.substring(5, hosts);
        String rest = u.substring(hosts + 3);
        int semi = rest.indexOf(';');
        String host = (semi < 0 ? rest : rest.substring(0, semi)).trim().toLowerCase(Locale.ROOT);
        String database = "";
        if (semi >= 0) {
            for (String option : rest.substring(semi + 1).split(";")) {
                int eq = option.indexOf('=');
                if (eq > 0 && SQLSERVER_DATABASE.contains(option.substring(0, eq).trim().toLowerCase(Locale.ROOT))) {
                    database = option.substring(eq + 1).trim();
                }
            }
        }
        int slash = host.indexOf('/');
        if (slash >= 0) {
            host = host.substring(0, slash);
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
            // (A descriptor: its words in one case and without white space, which it does not depend on.)
            return scheme + ":@" + target.replaceAll("\\s+", "").toLowerCase(Locale.ROOT);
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

    /** {@code s} up to the first of {@code chars}. */
    private static String cut(String s, String chars) {
        int i = firstOf(s, chars);
        return i < 0 ? s : s.substring(0, i);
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
