package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.util.List;
import java.util.Set;

import org.junit.jupiter.api.Test;

class ChartUserTest {

    @Test
    void theSameUserIsTheSameIdentityProviderUserNameAndSignInWhateverTheRoles() {
        ChartUser alice = ChartUser.of("default", "alice", List.of("Operator"));
        assertDoesNotThrow(() -> ChartUser.of("default", "alice", List.of("Administrator")).requireSame(alice));
        for (ChartUser other : List.of(ChartUser.of("other", "alice", List.of()), ChartUser.of("default", "bob", List.of()),
            ChartUser.ANONYMOUS)) {
            ChartException e = assertThrows(ChartException.class, () -> other.requireSame(alice));
            assertEquals(ChartException.Code.STALE, e.code());
        }
        // (Signed out meanwhile with the same name kept: not the same user.)
        ChartUser signedOut = new ChartUser("default", "alice", "alice", Set.of(), false);
        assertThrows(ChartException.class, () -> signedOut.requireSame(alice));
        assertDoesNotThrow(() -> ChartUser.ANONYMOUS.requireSame(ChartUser.ANONYMOUS));
    }
}
