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
    })
    void anotherDatabaseHasAnotherForm(String one, String other) {
        assertNotEquals(TableIdentity.normalUrl(one), TableIdentity.normalUrl(other));
    }

    @ParameterizedTest
    @CsvSource(delimiter = '|', value = {"d:x|pcu_chart_view"})
    void aTableIsKnownByAHashThatNamesNothing(String database, String table) {
        String key = TableIdentity.table(database, table);
        assertTrue(key.matches("t:[0-9a-f]{64}"), key);
        assertNotEquals(key, TableIdentity.table(database, "pcu2_chart_view"));
    }
}
