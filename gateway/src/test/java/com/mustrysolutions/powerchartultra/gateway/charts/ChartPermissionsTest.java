package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;

import org.junit.jupiter.api.Test;

class ChartPermissionsTest {

    static final ChartUser ALICE = ChartUser.of("default", "alice", List.of("Operator"));
    static final ChartUser BOB = ChartUser.of("default", "bob", List.of("Engineer"));
    static final ChartUser ADMIN = ChartUser.of("default", "root", List.of("Administrator"));
    static final ChartUser OTHER_SOURCE_ALICE = ChartUser.of("ldap", "alice", List.of("Operator"));

    static ChartRecord chart(ChartUser owner, Visibility v, List<String> roles, long deletedAt) {
        return new ChartRecord("id1", owner.source(), owner.userName(), owner.displayName(), "Secret title", "",
            v, roles, "{}", 1, 1, owner.userName(), 1, deletedAt);
    }

    final ChartPermissions open = new ChartPermissions("Administrator", List.of(), List.of(), List.of());

    @Test
    void ownerReadsAndEditsTheirPrivateChart() {
        ChartRecord c = chart(ALICE, Visibility.PRIVATE, List.of(), 0);
        assertTrue(open.canRead(ALICE, c));
        assertTrue(open.canEdit(ALICE, c));
        assertFalse(open.canRead(BOB, c));
        assertFalse(open.canEdit(BOB, c));
        assertEquals(ReadStatus.NO_ACCESS, open.readStatus(BOB, c));
    }

    @Test
    void ownershipIsUserSourcePlusUserName() {
        ChartRecord c = chart(ALICE, Visibility.PRIVATE, List.of(), 0);
        assertFalse(open.canRead(OTHER_SOURCE_ALICE, c));
        assertFalse(open.canEdit(OTHER_SOURCE_ALICE, c));
    }

    @Test
    void adminManagesEveryChart() {
        ChartRecord c = chart(ALICE, Visibility.PRIVATE, List.of(), 0);
        assertTrue(open.canRead(ADMIN, c));
        assertTrue(open.canEdit(ADMIN, c));
        assertTrue(open.isAdmin(ADMIN));
        assertFalse(open.isAdmin(ALICE));
    }

    @Test
    void sharedWithEveryoneIsReadableByAnonymousButNotEditable() {
        ChartRecord c = chart(ALICE, Visibility.EVERYONE, List.of(), 0);
        assertTrue(open.canRead(ChartUser.ANONYMOUS, c));
        assertTrue(open.canRead(BOB, c));
        assertFalse(open.canEdit(BOB, c));
        assertFalse(open.canEdit(ChartUser.ANONYMOUS, c));
    }

    @Test
    void sharedWithRolesNeedsOneOfTheRolesIgnoringCase() {
        ChartRecord c = chart(ALICE, Visibility.ROLES, List.of("engineer"), 0);
        assertTrue(open.canRead(BOB, c));
        assertFalse(open.canRead(ChartUser.of("default", "carol", List.of("Operator")), c));
        assertFalse(open.canRead(ChartUser.ANONYMOUS, c));
    }

    @Test
    void anonymousCannotSave() {
        assertFalse(open.canSave(ChartUser.ANONYMOUS));
        assertFalse(open.canShare(ChartUser.ANONYMOUS));
        assertTrue(open.canSave(ALICE));
    }

    @Test
    void saveAndShareRolesRestrict() {
        ChartPermissions p = new ChartPermissions("Administrator", List.of("Engineer"), List.of("Lead"), List.of());
        assertFalse(p.canSave(ALICE));
        assertTrue(p.canSave(BOB));
        assertFalse(p.canShare(BOB));
        assertTrue(p.canShare(ChartUser.of("default", "lead", List.of("Engineer", "Lead"))));
        // An admin may always save and share.
        assertTrue(p.canSave(ADMIN));
        assertTrue(p.canShare(ADMIN));
        // Making a chart private needs only save rights.
        assertTrue(p.canSetVisibility(BOB, Visibility.PRIVATE));
        assertFalse(p.canSetVisibility(BOB, Visibility.EVERYONE));
    }

    @Test
    void anOwnerWhoLostSaveRightsCannotEditAnyMore() {
        ChartPermissions p = new ChartPermissions("Administrator", List.of("Engineer"), List.of(), List.of());
        ChartRecord c = chart(ALICE, Visibility.PRIVATE, List.of(), 0);
        assertTrue(p.canRead(ALICE, c));
        assertFalse(p.canEdit(ALICE, c));
    }

    @Test
    void deletedChartsReadAsRemovedForEveryone() {
        ChartRecord c = chart(ALICE, Visibility.EVERYONE, List.of(), 99);
        assertEquals(ReadStatus.REMOVED, open.readStatus(ALICE, c));
        assertEquals(ReadStatus.REMOVED, open.readStatus(ADMIN, c));
        assertFalse(open.canEdit(ADMIN, c));
        assertEquals(ReadStatus.NOT_FOUND, open.readStatus(ALICE, null));
    }

    @Test
    void blankAdminRoleMakesNobodyAdmin() {
        ChartPermissions p = new ChartPermissions("", List.of(), List.of(), List.of());
        assertFalse(p.isAdmin(ChartUser.of("default", "x", List.of(""))));
    }

    @Test
    void notesFollowNoteRolesElseSaveRoles() {
        assertTrue(open.canNote(ALICE));
        assertFalse(open.canNote(ChartUser.ANONYMOUS));
        ChartPermissions saveOnly = new ChartPermissions("Administrator", List.of("Engineer"), List.of(), List.of());
        assertFalse(saveOnly.canNote(ALICE));
        assertTrue(saveOnly.canNote(BOB));
        ChartPermissions noteRoles = new ChartPermissions("Administrator", List.of("Engineer"), List.of(), List.of("Operator"));
        assertTrue(noteRoles.canNote(ALICE));
        assertFalse(noteRoles.canNote(BOB));
        assertTrue(noteRoles.canNote(ADMIN));
    }

    @Test
    void unknownVisibilityIsPrivate() {
        assertEquals(Visibility.PRIVATE, Visibility.parse("public"));
        assertEquals(Visibility.PRIVATE, Visibility.parse(null));
        assertEquals(Visibility.ROLES, Visibility.parse(" Roles "));
    }
}
