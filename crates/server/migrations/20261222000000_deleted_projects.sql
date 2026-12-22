-- When the project was deleted (Unix time in milliseconds). Its files and history stay until it is
-- restored, deleted for good, or 30 days have passed. NULL: not deleted.
ALTER TABLE projects ADD COLUMN deleted_at INTEGER;
