package com.mustrysolutions.powerchartultra.gateway.config;

import java.util.Map;

import com.mustrysolutions.powerchartultra.gateway.charts.TableClaims;

/** Test fixtures for chart table ownership: records and claims from before keys, by name. */
public final class OwnershipFixtures {

    private OwnershipFixtures() {
    }

    /** Records without keys, by name in lower case (null: one that cannot be read). */
    public static TableOwnership.TableOwners byName(Map<String, ChartConfiguration> records) {
        return new TableOwnership.TableOwners(records.entrySet().stream()
            .map(e -> new TableOwnership.TableOwners.Owner(e.getKey(), null, e.getValue())).toList());
    }

    /** {@link TableOwnership#keepsTable} for a claim from before keys and records without keys. */
    public static boolean keepsTable(String owner, String claimId, String self, ChartConfiguration mine,
            Map<String, ChartConfiguration> records, TableOwnership.Claims claims) {
        return TableOwnership.keepsTable(new TableClaims.Claim(owner, claimId), self, null, mine, byName(records), claims);
    }
}
