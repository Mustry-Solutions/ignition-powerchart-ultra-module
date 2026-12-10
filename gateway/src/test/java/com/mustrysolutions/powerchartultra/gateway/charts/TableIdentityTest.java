package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

class TableIdentityTest {

    /** Two URLs of one database that differ only in their user, password, options or spelling: one form. */
    @ParameterizedTest
    @CsvSource(delimiter = '|', value = {
        "jdbc:postgresql://db.example:5432/charts?user=ign&password=s3cret|"
            + "jdbc:postgresql://DB.example/charts?ApplicationName=Ignition&ssl=true",
        "jdbc:mysql://ign:s3cret@db.example/charts?useSSL=false|jdbc:mysql://db.example:3306/charts",
        "jdbc:mariadb://db.example:3306/charts;sessionVariables=x|jdbc:mariadb://DB.EXAMPLE/charts",
        "jdbc:sqlserver://SQL01\\\\PLANT:1433;databaseName=Charts;user=sa;password=s3cret;encrypt=true|"
            + "jdbc:sqlserver://sql01\\\\plant;applicationName=Ignition;DatabaseName=Charts",
        "jdbc:oracle:thin:ign/s3cret@DB.example:1521:ORCL|jdbc:oracle:thin:@db.example:ORCL",
        "jdbc:oracle:thin:@//DB.example/charts|jdbc:oracle:thin:ign/s3cret@//db.example:1521/charts",
        "jdbc:h2:mem:charts;DB_CLOSE_DELAY=-1;PASSWORD=s3cret|jdbc:h2:mem:charts",
        "jdbc:sqlite:/var/data/charts.db?journal_mode=WAL|jdbc:sqlite:/var/data/charts.db",
        // (Key=value forms: their addresses in any order, their options left out.)
        "jdbc:oracle:thin:@(DESCRIPTION=(CONNECT_TIMEOUT=5)(RETRY_COUNT=3)(ADDRESS_LIST=(ADDRESS=(PROTOCOL=TCP)"
            + "(HOST=DB1.example)(PORT=1521))(ADDRESS=(PROTOCOL=TCP)(HOST=db2.example)(PORT=1521)))"
            + "(CONNECT_DATA=(SERVICE_NAME=charts)))|"
            + "jdbc:oracle:thin:@( DESCRIPTION = (CONNECT_TIMEOUT=60)(TRANSPORT_CONNECT_TIMEOUT=3)(ADDRESS_LIST="
            + "(LOAD_BALANCE=on)(ADDRESS=(PROTOCOL=TCPS)(HOST=db2.example))(ADDRESS=(HOST=db1.example)(PORT=1521)))"
            + "(CONNECT_DATA=(SERVER=DEDICATED)(SERVICE_NAME=CHARTS)))",
        "jdbc:mysql://address=(host=DB.example)(port=3306)(connectTimeout=5)/charts|"
            + "jdbc:mysql://db.example/charts?connectTimeout=10",
        "jdbc:mysql://(host=db.example,port=3306,sslMode=DISABLED)/charts|jdbc:mysql://db.example:3306/charts",
        "jdbc:sqlserver://;serverName=SQL01;portNumber=1433;databaseName=Charts;loginTimeout=5|"
            + "jdbc:sqlserver://sql01;databaseName=Charts;loginTimeout=30",
        "jdbc:sqlserver://sql01;portNumber=1500;databaseName=Charts|jdbc:sqlserver://SQL01:1500;databaseName=Charts",
    })
    void urlsOfOneDatabaseHaveOneForm(String one, String other) {
        assertEquals(TableIdentity.normalUrl(one), TableIdentity.normalUrl(other));
        assertFalse(TableIdentity.normalUrl(one).contains("s3cret"), TableIdentity.normalUrl(one));
        assertFalse(TableIdentity.normalUrl(one).contains("ign"), TableIdentity.normalUrl(one));
    }

    /** Another host, port, database, instance or file is another database. */
    @ParameterizedTest
    @CsvSource(delimiter = '|', value = {
        "jdbc:postgresql://db.example/charts|jdbc:postgresql://db.example/other",
        "jdbc:postgresql://db.example/charts|jdbc:postgresql://db.example:5433/charts",
        "jdbc:postgresql://db.example/charts|jdbc:postgresql://db2.example/charts",
        "jdbc:sqlserver://sql01;databaseName=Charts|jdbc:sqlserver://sql01;databaseName=Other",
        "jdbc:sqlserver://sql01\\\\a;databaseName=Charts|jdbc:sqlserver://sql01\\\\b;databaseName=Charts",
        "jdbc:oracle:thin:@db.example:1521:ORCL|jdbc:oracle:thin:@db.example:1521:TEST",
        "jdbc:sqlite:/var/data/charts.db|jdbc:sqlite:/var/data/other.db",
        "jdbc:oracle:thin:@(DESCRIPTION=(ADDRESS=(HOST=db.example)(PORT=1521))(CONNECT_DATA=(SERVICE_NAME=charts)))|"
            + "jdbc:oracle:thin:@(DESCRIPTION=(ADDRESS=(HOST=db.example)(PORT=1521))(CONNECT_DATA=(SERVICE_NAME=test)))",
        "jdbc:oracle:thin:@(DESCRIPTION=(ADDRESS=(HOST=db.example)(PORT=1521))(CONNECT_DATA=(SID=ORCL)))|"
            + "jdbc:oracle:thin:@(DESCRIPTION=(ADDRESS=(HOST=db.example)(PORT=1522))(CONNECT_DATA=(SID=ORCL)))",
        "jdbc:oracle:thin:@(DESCRIPTION=(ADDRESS=(HOST=db1.example))(CONNECT_DATA=(SID=ORCL)))|"
            + "jdbc:oracle:thin:@(DESCRIPTION=(ADDRESS=(HOST=db2.example))(CONNECT_DATA=(SID=ORCL)))",
        "jdbc:mysql://address=(host=db.example)(port=3306)/charts|jdbc:mysql://address=(host=db.example)(port=3307)/charts",
    })
    void anotherDatabaseHasAnotherForm(String one, String other) {
        assertNotEquals(TableIdentity.normalUrl(one), TableIdentity.normalUrl(other));
    }

    /** A connect descriptor whose timeout changed reaches the same database: the same key. */
    @org.junit.jupiter.api.Test
    void aConnectTimeoutChangedKeepsTheKey() {
        String before = "jdbc:oracle:thin:@(DESCRIPTION=(CONNECT_TIMEOUT=10)(ADDRESS=(PROTOCOL=TCP)(HOST=db.example)"
            + "(PORT=1521))(CONNECT_DATA=(SERVICE_NAME=charts)))";
        String after = before.replace("(CONNECT_TIMEOUT=10)", "(CONNECT_TIMEOUT=90)(RETRY_COUNT=2)");
        assertEquals(TableIdentity.normalUrl(before), TableIdentity.normalUrl(after));
        assertEquals("jdbc:oracle:thin:@db.example:1521;service_name=charts", TableIdentity.normalUrl(before));
    }

    @ParameterizedTest
    @CsvSource(delimiter = '|', value = {"d:x|pcu_chart_view"})
    void aTableIsKnownByAHashThatNamesNothing(String database, String table) {
        String key = TableIdentity.table(database, table);
        assertTrue(key.matches("t:[0-9a-f]{64}"), key);
        assertNotEquals(key, TableIdentity.table(database, "pcu2_chart_view"));
    }
}
