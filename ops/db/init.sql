-- Demo data for the bound-pen example in the sample project (the manual, "Bound pens").
-- Lab samples: pH and turbidity taken about every four hours, entered by hand.
CREATE TABLE lab_samples (
    sampled_at  TIMESTAMPTZ NOT NULL,
    parameter   TEXT        NOT NULL,
    value       DOUBLE PRECISION,
    approved    BOOLEAN     NOT NULL DEFAULT TRUE
);

INSERT INTO lab_samples (sampled_at, parameter, value, approved)
SELECT ts, 'pH',
       round((7.1 + 0.25 * sin(extract(epoch FROM ts) / 86400.0 * 2 * pi()) + (random() - 0.5) * 0.15)::numeric, 2),
       random() > 0.05
FROM generate_series(now() - interval '60 days', now(), interval '4 hours') AS ts;

INSERT INTO lab_samples (sampled_at, parameter, value)
SELECT ts, 'Turbidity', round((0.4 + random() * 0.3)::numeric, 2)
FROM generate_series(now() - interval '60 days', now(), interval '6 hours') AS ts;

-- Batches, shown as bound annotations over the chart.
CREATE TABLE batches (
    batch_id   TEXT        NOT NULL,
    started_at TIMESTAMPTZ NOT NULL,
    ended_at   TIMESTAMPTZ
);

INSERT INTO batches (batch_id, started_at, ended_at)
SELECT 'B' || to_char(ts, 'YYMMDDHH24'), ts, ts + interval '5 hours'
FROM generate_series(date_trunc('day', now()) - interval '30 days', now(), interval '12 hours') AS ts;

-- The Mustry TimescaleDB historian's database (historian provider "Timescale"). The
-- historian creates the timescaledb extension and its tables itself.
CREATE DATABASE historian;
