UPDATE rg_flag AS f
SET status = 'cleared', cleared_at = now()
FROM (
  SELECT id, row_number() OVER (
    PARTITION BY user_id, flag_type, coalesce(limit_type, '')
    ORDER BY flagged_at ASC, id ASC
  ) AS age_rank
  FROM rg_flag
  WHERE status = 'active'
) AS ranked
WHERE f.id = ranked.id AND ranked.age_rank > 1;
