ALTER TABLE playback_qoe ADD COLUMN source_key TEXT;
ALTER TABLE playback_qoe ADD COLUMN attribution TEXT;

CREATE INDEX IF NOT EXISTS idx_playback_qoe_source_time
ON playback_qoe(source_key, received_at DESC);
