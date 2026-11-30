package com.mustrysolutions.powerchartultra.gateway.perspective;

import com.mustrysolutions.powerchartultra.gateway.charts.ChartUser;
import com.mustrysolutions.powerchartultra.gateway.perspective.ConfigSelection.Selection;

/**
 * What one request of a chart keeps across every wait, from the moment its event is handled to its
 * answer: the configuration selection it arrived under, the session's user as the session had it
 * then ({@code identity}: identity provider and username) and its deadline. Never what it was
 * allowed: {@link Authorization} decides that afresh each time it is asked, and refuses the
 * request as stale once the component selects another configuration or the session's user is no
 * longer {@code identity} (a sign-in or sign-out meanwhile), so a request is never answered or
 * written for anyone but who sent it.
 */
record ChartRequest(Selection selection, ChartUser identity, long deadline) {}
