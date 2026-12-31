-- name: HistoryAddFromArchive :one
INSERT INTO Histories(
	username,
	post_type,
	post_owner,
	post,
	post_date,
	files,
	categories)
VALUES (
	sqlc.arg(
		username) ::text,
	sqlc.arg(
		post_type) ::post_type,
	sqlc.arg(
		post_owner) ::text,
	sqlc.arg(
		post) ::text,
	sqlc.arg(
		post_date) ::timestamptz,
	sqlc.arg(
		files) ::text[],
	sqlc.arg(
		categories) ::text[])
RETURNING
	*;

-- name: HistoryAdd :one
INSERT INTO Histories(
	username,
	post_type,
	post_owner,
	post,
	post_date,
	files,
	categories,
	coordinates)
VALUES (
	sqlc.arg(
		username) ::text,
	sqlc.arg(
		post_type) ::post_type,
	sqlc.arg(
		post_owner) ::text,
	sqlc.arg(
		post) ::text,
	NOW(),
	sqlc.arg(
		files) ::text[],
	sqlc.arg(categories) ::text[],
(
		CASE WHEN sqlc.arg(
	latitude)::DOUBLE PRECISION != 0
			AND sqlc.arg(
		longitude)::DOUBLE PRECISION != 0 THEN
			point(
				sqlc.arg(latitude)::DOUBLE PRECISION, sqlc.arg(longitude)::DOUBLE PRECISION)
		ELSE
			NULL
		END))
RETURNING
	*;

-- name: HistoryUpdateCategories :one
UPDATE
	Histories
SET
	categories = sqlc.slice(categories)::text[]
WHERE
	post_type = sqlc.arg(post_type)::post_type
	AND post = sqlc.arg(post)::text
	AND post_owner = sqlc.arg(post_owner)::text
	AND username = sqlc.arg(username)::text
RETURNING
	*;

-- name: UpdateHistoryRemoveFile :one
UPDATE
	Histories
SET
	files = array_remove(files, sqlc.arg(file)::text)
WHERE
	post_type = sqlc.arg(post_type)::post_type
	AND post = sqlc.arg(post)::text
	AND post_owner = sqlc.arg(post_owner)::text
	AND username = sqlc.arg(username)::text
RETURNING
	*;

-- name: UpdateHistoryDuplicateFile :one
UPDATE
	Histories
SET
	files = files[1 : array_position(files, sqlc.arg(file)::text)] || ARRAY[sqlc.arg(duplicate)::text] || files[array_position(files, sqlc.arg(file)::text) + 1 : array_length(files, 1)]
WHERE
	post_type = sqlc.arg(post_type)::post_type
	AND post = sqlc.arg(post)::text
	AND post_owner = sqlc.arg(post_owner)::text
	AND username = sqlc.arg(username)::text
RETURNING
	*;

-- name: HistoryUpdateOwner :exec
UPDATE
	Histories
SET
	post_owner = sqlc.arg(new_owner)::text
WHERE
	post_type = sqlc.arg(post_type)::post_type
	AND post_owner = sqlc.arg(old_owner)::text
	AND username = sqlc.arg(username)::text;

-- name: HistoryUpdatePostOwner :one
UPDATE
	Histories
SET
	post_owner = sqlc.arg(new_owner)::text
WHERE
	post_type = sqlc.arg(post_type)::post_type
	AND post_owner = sqlc.arg(old_owner)::text
	AND post = sqlc.arg(post)::text
	AND username = sqlc.arg(username)::text
RETURNING
	*;

-- name: HistoriesByOwner :many
SELECT
	*
FROM
	Histories
WHERE
	post_type = sqlc.arg(post_type)::post_type
	AND post_owner = sqlc.arg(post_owner)::text
	AND username = sqlc.arg(username)::text
ORDER BY
	post_date ASC,
	post ASC;

-- name: HistoryCountByOwner :one
SELECT
	count(*)
FROM
	Histories
WHERE
	post_type = sqlc.arg(post_type)::post_type
	AND post_owner = sqlc.arg(post_owner)::text
	AND username = sqlc.arg(username)::text;

-- name: HistoryUpdateCoordinates :exec
UPDATE
	Histories
SET
	coordinates = point(sqlc.arg(latitude), sqlc.arg(longitude))
WHERE
	post_type = sqlc.arg(post_type)::post_type
	AND post_owner = sqlc.arg(post_owner)::text
	AND post = sqlc.arg(post)::text
	AND username = sqlc.arg(username)::text;

-- name: HistoriesCategoryRename :exec
UPDATE
	Histories
SET
	categories =(
		SELECT
			array_agg(c ORDER BY c)
		FROM
			unnest(array_replace(categories, sqlc.arg(old_category)::text, sqlc.arg(new_category)::text)) AS c)
WHERE
	username = sqlc.arg(username)::text
	AND sqlc.arg(old_category)::text = ANY (categories);

-- name: HistoryGet :one
SELECT
	*
FROM
	Histories
WHERE
	post_type = sqlc.arg(post_type)::post_type
	AND post = sqlc.arg(post)::text
	AND username = sqlc.arg(username)::text;

-- name: HistoryGetByOwner :one
SELECT
	*
FROM
	Histories
WHERE
	post_type = sqlc.arg(post_type)::post_type
	AND post_owner = sqlc.arg(post_owner)::text
	AND post = sqlc.arg(post)::text
	AND username = sqlc.arg(username)::text;

-- name: HistoryCountByFile :one
SELECT
	count(*)
FROM
	Histories
WHERE
	post_type = sqlc.arg(post_type)::post_type
	AND post_owner = sqlc.arg(post_owner)::text
	AND sqlc.arg(file)::text = ANY (files)
	AND username = sqlc.arg(username)::text;

-- https://docs.sqlc.dev/en/stable/howto/select.html#passing-a-slice-as-a-parameter-to-a-query
-- https://docs.sqlc.dev/en/stable/howto/named_parameters.html
-- name: HistoryGetPage :many
SELECT
	*
FROM
	Histories
WHERE
	post_type = ANY (sqlc.slice(post_types)::post_type[])
	AND (sqlc.arg(demo)::boolean
		OR ((sqlc.arg(exclusive)::boolean
				AND categories = COALESCE(sqlc.slice(categories)::text[], ARRAY[]::text[]))
			OR (NOT sqlc.arg(exclusive)::boolean
				AND (categories && COALESCE(sqlc.slice(categories)::text[], ARRAY[]::text[])
					OR (COALESCE(sqlc.slice(categories)::text[], ARRAY[]::text[]) = COALESCE(sqlc.slice(user_categories)::text[], ARRAY[]::text[])
						AND cardinality(categories) = 0)))))
	AND (cardinality(COALESCE(sqlc.slice(post_owners)::text[], ARRAY[]::text[])) = 0
		OR EXISTS (
			SELECT
				1
			FROM
				unnest(sqlc.slice(post_owners)::text[]) AS owner_filter(OWNER)
			WHERE
				Histories.post_owner LIKE FORMAT('%%%s%%', owner_filter.owner)))
	AND (post_date >= sqlc.narg(from_date)::timestamptz
			OR sqlc.narg(from_date) IS NULL)
	AND (post_date <= sqlc.narg(to_date)::timestamptz
			OR sqlc.narg(to_date) IS NULL)
	AND username = sqlc.arg(username)::text
	AND (NOT sqlc.arg(only_with_coordinates)::boolean
		OR (sqlc.arg(only_with_coordinates)::boolean
			AND coordinates IS NOT NULL))
	AND (NOT sqlc.arg(only_video)::boolean
		OR EXISTS (
			SELECT
				1
			FROM
				unnest(files) AS file
			WHERE
				file ~* '\.(mp4|webm)$'))
ORDER BY
	post_date DESC
LIMIT CASE WHEN NOT sqlc.arg(only_with_coordinates)::boolean THEN
	sqlc.arg(page_size)::int
ELSE
	NULL
END OFFSET CASE WHEN NOT sqlc.arg(only_with_coordinates)::boolean THEN
	sqlc.arg(page)::int
ELSE
	0
END;

-- name: HistoryCount :one
SELECT
	count(*)
FROM
	Histories
WHERE
	post_type = ANY (sqlc.slice(post_types)::post_type[])
	AND (sqlc.arg(demo)::boolean
		OR ((sqlc.arg(exclusive)::boolean
				AND categories = COALESCE(sqlc.slice(categories)::text[], ARRAY[]::text[]))
			OR (NOT sqlc.arg(exclusive)::boolean
				AND (categories && COALESCE(sqlc.slice(categories)::text[], ARRAY[]::text[])
					OR (COALESCE(sqlc.slice(categories)::text[], ARRAY[]::text[]) = COALESCE(sqlc.slice(user_categories)::text[], ARRAY[]::text[])
						AND cardinality(categories) = 0)))))
	AND (cardinality(COALESCE(sqlc.slice(post_owners)::text[], ARRAY[]::text[])) = 0
		OR EXISTS (
			SELECT
				1
			FROM
				unnest(sqlc.slice(post_owners)::text[]) AS owner_filter(OWNER)
			WHERE
				Histories.post_owner LIKE FORMAT('%%%s%%', owner_filter.owner)))
	AND (post_date >= sqlc.narg(from_date)::timestamptz
			OR sqlc.narg(from_date) IS NULL)
	AND (post_date <= sqlc.narg(to_date)::timestamptz
			OR sqlc.narg(to_date) IS NULL)
	AND username = sqlc.arg(username)::text
	AND (NOT sqlc.arg(only_with_coordinates)::boolean
		OR (sqlc.arg(only_with_coordinates)::boolean
			AND coordinates IS NOT NULL))
	AND (NOT sqlc.arg(only_video)::boolean
		OR EXISTS (
			SELECT
				1
			FROM
				unnest(files) AS file
			WHERE
				file ~* '\.(mp4|webm)$'));

-- name: HistoryOwners :many
SELECT DISTINCT
	post_owner,
	CASE WHEN post_type IN ('instagram', 'highlight', 'story') THEN
		'instagram'::post_type
	ELSE
		post_type::post_type
	END AS post_type
FROM
	Histories
WHERE
	post_type = ANY (sqlc.slice(post_types)::post_type[])
	AND (sqlc.arg(demo)::boolean
		OR ((sqlc.arg(exclusive)::boolean
				AND categories = COALESCE(sqlc.slice(categories)::text[], ARRAY[]::text[]))
			OR (NOT sqlc.arg(exclusive)::boolean
				AND (categories && COALESCE(sqlc.slice(categories)::text[], ARRAY[]::text[])
					OR (COALESCE(sqlc.slice(categories)::text[], ARRAY[]::text[]) = COALESCE(sqlc.slice(user_categories)::text[], ARRAY[]::text[])
						AND cardinality(categories) = 0)))))
	AND post_owner LIKE FORMAT('%%%s%%', sqlc.arg(post_owner)::text)
	AND (post_date >= sqlc.narg(from_date)::timestamptz
			OR sqlc.narg(from_date) IS NULL)
	AND (post_date <= sqlc.narg(to_date)::timestamptz
			OR sqlc.narg(to_date) IS NULL)
	AND username = sqlc.arg(username)::text
	AND (NOT sqlc.arg(only_with_coordinates)::boolean
		OR (sqlc.arg(only_with_coordinates)::boolean
			AND coordinates IS NOT NULL))
	AND (NOT sqlc.arg(only_video)::boolean
		OR EXISTS (
			SELECT
				1
			FROM
				unnest(files) AS file
			WHERE
				file ~* '\.(mp4|webm)$'));

-- name: HistoryRemove :exec
DELETE FROM Histories
WHERE post_type = sqlc.arg(post_type)::post_type
	AND post_owner = sqlc.arg(post_owner)::text
	AND post = sqlc.arg(post)::text
	AND username = sqlc.arg(username)::text;

