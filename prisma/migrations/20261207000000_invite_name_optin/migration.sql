-- Invite links are private by default: only users who opt in expose their first
-- name on /join pages, social previews and share text.
ALTER TABLE "users" ADD COLUMN "shareNameInInvites" BOOLEAN NOT NULL DEFAULT false;
