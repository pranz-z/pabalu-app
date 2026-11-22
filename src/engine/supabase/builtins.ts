/*
 * SQL functions known not to read or write app tables. Anything else that the project's SQL
 * doesn't define is an unknown. A missing entry costs an extra unknown. A wrong entry costs a false fact.
 */
const words = (list: string) => new Set(list.trim().split(/\s+/))

// Left out on purpose: anything that runs SQL given as text (query_to_xml, dblink, cursor helpers),
// schedules it (cron), or calls out (net, http).
const core = words(`
  abs ceil ceiling floor round trunc mod power pow sqrt exp ln log sign random gen_random_uuid uuidv4 uuidv7
  div greatest least width_bucket degrees radians pi sin cos tan asin acos atan atan2
  coalesce nullif num_nulls num_nonnulls
  length char_length character_length octet_length bit_length lower upper initcap btrim ltrim rtrim trim lpad rpad
  left right substr substring replace translate reverse repeat strpos position starts_with split_part concat concat_ws
  format quote_ident quote_literal quote_nullable md5 sha224 sha256 sha384 sha512 encode decode convert_to convert_from
  regexp_replace regexp_match regexp_matches regexp_split_to_array regexp_split_to_table regexp_count regexp_like regexp_substr
  string_to_array string_to_table array_to_string to_char to_number to_date to_timestamp to_hex chr ascii overlay normalize
  like_escape similar_to_escape
  now clock_timestamp statement_timestamp transaction_timestamp timeofday date_trunc date_part extract age make_date make_time
  make_timestamp make_timestamptz make_interval justify_days justify_hours justify_interval isfinite timezone date_bin
  count sum avg min max bool_and bool_or every array_agg string_agg json_agg jsonb_agg json_object_agg jsonb_object_agg
  stddev variance percentile_cont percentile_disc mode corr any_value
  row_number rank dense_rank percent_rank cume_dist ntile lag lead first_value last_value nth_value
  array_length array_append array_prepend array_cat array_position array_positions array_remove array_replace
  cardinality unnest generate_series generate_subscripts array_upper array_lower array_dims
  to_json to_jsonb row_to_json array_to_json json_build_object jsonb_build_object json_build_array jsonb_build_array
  json_object jsonb_object json_extract_path json_extract_path_text jsonb_extract_path jsonb_extract_path_text
  json_array_length jsonb_array_length json_array_elements jsonb_array_elements json_array_elements_text jsonb_array_elements_text
  json_each jsonb_each json_each_text jsonb_each_text json_object_keys jsonb_object_keys json_typeof jsonb_typeof
  jsonb_set jsonb_insert jsonb_strip_nulls json_strip_nulls jsonb_pretty jsonb_path_exists jsonb_path_query jsonb_path_query_array
  jsonb_populate_record jsonb_to_record jsonb_to_recordset json_to_record json_to_recordset
  to_tsvector to_tsquery plainto_tsquery phraseto_tsquery websearch_to_tsquery ts_rank ts_rank_cd ts_headline setweight
  lower_inc upper_inc isempty int4range int8range numrange daterange tsrange tstzrange range_merge
  current_setting set_config pg_advisory_lock pg_advisory_unlock pg_advisory_xact_lock pg_try_advisory_lock
  pg_try_advisory_xact_lock hashtext hashtextextended hashint8 pg_notify pg_typeof nextval currval setval lastval
  row grouping exists txid_current pg_column_size xmlforest xmlelement
  tsvector_update_trigger suppress_redundant_updates_trigger
`)

const extensions = words(`
  gen_random_uuid uuid_generate_v4 uuid_generate_v1 uuid_generate_v1mc uuid_generate_v5 gen_random_bytes gen_salt crypt
  digest hmac moddatetime similarity word_similarity unaccent
`)

const platform: Record<string, ReadonlySet<string>> = {
  auth: words('uid role jwt email'),
  storage: words('foldername filename extension'),
  extensions,
  pg_catalog: core,
}

export function harmless(parts: string[]) {
  const name = parts.at(-1) ?? ''
  return parts.length > 1 ? Object.hasOwn(platform, parts.at(-2)!) && platform[parts.at(-2)!].has(name) : core.has(name) || extensions.has(name)
}
