-- Languages are stored as canonical codes ('ar', 'ml', ...), not free-text labels.
-- Existing rows hold whatever the form once sent ("Arabic", "Filipino"), so map
-- them across, keeping order (the first is the primary language), dropping
-- anything unrecognised and capping at three.
CREATE TEMP TABLE lang_map (label text PRIMARY KEY, code text NOT NULL);
INSERT INTO lang_map (label, code) VALUES
  ('english','en'),('en','en'),('arabic','ar'),('ar','ar'),('hindi','hi'),('hi','hi'),
  ('urdu','ur'),('ur','ur'),('filipino','fil'),('tagalog','fil'),('fil','fil'),('tl','fil'),
  ('malayalam','ml'),('ml','ml'),('farsi','fa'),('persian','fa'),('fa','fa'),
  ('turkish','tr'),('tr','tr'),('bengali','bn'),('bn','bn'),('russian','ru'),('ru','ru'),
  ('french','fr'),('fr','fr'),('spanish','es'),('es','es'),('german','de'),('de','de'),
  ('chinese','zh'),('zh','zh'),('tamil','ta'),('ta','ta'),('nepali','ne'),('ne','ne'),
  ('sinhala','si'),('si','si'),('other','other');

UPDATE "profiles" p SET "languages" = COALESCE((
  SELECT jsonb_agg(t.code ORDER BY t.first_pos) FROM (
    SELECT m.code, MIN(e.pos) AS first_pos
    FROM jsonb_array_elements_text(p."languages") WITH ORDINALITY AS e(val, pos)
    JOIN lang_map m ON m.label = lower(trim(e.val))
    GROUP BY m.code
    ORDER BY MIN(e.pos)
    LIMIT 3
  ) t
), '[]'::jsonb)
WHERE jsonb_typeof(p."languages") = 'array' AND jsonb_array_length(p."languages") > 0;

UPDATE "user_preferences" u SET "languages" = COALESCE((
  SELECT jsonb_agg(t.code ORDER BY t.first_pos) FROM (
    SELECT m.code, MIN(e.pos) AS first_pos
    FROM jsonb_array_elements_text(u."languages") WITH ORDINALITY AS e(val, pos)
    JOIN lang_map m ON m.label = lower(trim(e.val))
    GROUP BY m.code
    ORDER BY MIN(e.pos)
    LIMIT 5
  ) t
), '[]'::jsonb)
WHERE jsonb_typeof(u."languages") = 'array' AND jsonb_array_length(u."languages") > 0;

DROP TABLE lang_map;
