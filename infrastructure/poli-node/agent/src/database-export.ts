import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import pg from "pg";
import { to as copyTo } from "pg-copy-streams";
import { canonicalJson } from "./canonical.js";
import { run } from "./process.js";
import { PUBLIC_TABLE_SET, PUBLIC_TABLES, schemaManifestSchema, type SchemaManifest } from "./spec.js";

const { Client } = pg;

type PublicTable = (typeof PUBLIC_TABLES)[number];

// This is deliberately an allowlist, not a denylist. A migration that adds a
// column to a public table must receive an explicit release-policy review
// before that column can enter an irreversible public bundle.
const PUBLIC_RELEASE_COLUMNS = {
  cofog_functions: "code label description icon color sort_order",
  companies: "id entity_id name normalized_name dedupe_key registry jurisdiction_code company_number legal_form status sector incorporation_date dissolution_date website source_url data_source fetched_at created_at updated_at",
  company_officers: "id company_id actor_id name role start_date end_date source_url data_source content_hash fetched_at created_at",
  country_demographics: "country_code year population gdp_million_eur gdp_per_capita_eur area_km2 data_source source_url fetched_at created_at updated_at",
  country_metadata: "country_code country_name entity_id wikipedia_title wikipedia_url description summary capital head_of_state head_of_government population area_km2 coordinates flag_emoji flag_image_url locator_map_url officeholders source_updated_at created_at updated_at",
  entities: "id kind canonical_name slug summary first_seen_at last_seen_at created_at updated_at",
  entity_aliases: "id entity_id scheme value valid_from valid_to source trust_level created_at",
  government_expenditure: "id country_code year cofog_code cofog_label amount_million_eur pct_of_gdp pct_of_total_expenditure sector na_item is_provisional data_source source_url fetched_at created_at updated_at",
  influence_actors: "id entity_id actor_kind name normalized_name country_code country_name jurisdiction sector description website is_pep is_state_linked external_id data_source source_url trust_level fetched_at created_at updated_at",
  influence_clients: "id entity_id actor_id company_id external_client_id name normalized_name client_kind country_code country_name principal_country_code principal_country_name sector is_foreign_principal data_source source_url trust_level fetched_at created_at updated_at",
  influence_contacts: "id filing_id lobby_actor_id client_id target_politician_id target_actor_id target_name target_institution target_country_code contact_date contact_type subject location source_url data_source trust_level content_hash fetched_at created_at",
  influence_filings: "id filing_id filing_type registrant_actor_id registrant_name client_id client_name principal_country_code principal_country_name year quarter period_start period_end issue_areas target_institutions amount_reported amount_low amount_high currency description source_url data_source trust_level fetched_at created_at updated_at",
  influence_money: "id filing_id payer_client_id payer_actor_id recipient_actor_id recipient_company_id money_type amount_low amount_high amount_exact currency period_start period_end description source_url data_source trust_level content_hash fetched_at created_at",
  influence_registry_overview: "filings_total clients_total actors_total companies_total contacts_total money_rows_total recorded_amount_total",
  lobby_meetings: "id lobby_id politician_id meeting_date subject commissioner_org role_of_politician data_source source_url fetched_at created_at",
  lobby_organisations: "id transparency_id name legal_name category subcategory country_of_hq website registered_at last_updated_tr accreditation_count data_source source_url fetched_at created_at updated_at",
  lobby_spend: "id lobby_id year declared_amount_eur_low declared_amount_eur_high full_time_equivalents category_breakdown data_source source_url fetched_at created_at",
  political_events: "id politician_id hash event_type title description source source_url source_handle sentiment entities evidence_count event_timestamp created_at trust_level valid_from valid_to extraction_model extraction_confidence",
  politician_current_office_compensation: "politician_id politician_name politician_role politician_country_code politician_jurisdiction id country_code country_name jurisdiction chamber_id office_type office_title role_patterns year effective_date date_to period amount annual_amount currency annual_amount_eur source_url source_label source_type trust_level notes created_at updated_at",
  politician_data_observatory_overview: "id name role country_code country_name party_name party_abbreviation jurisdiction wikipedia_url enriched_at birth_year twitter_handle has_biography has_photo",
  politician_finances: "id politician_id annual_salary currency side_income declared_assets property_value declared_debt salary_source declaration_year notes created_at updated_at",
  politician_investments: "id politician_id company_name sector investment_type estimated_value currency is_active disclosure_date notes created_at",
  politician_positions: "id politician_id economic_score social_score eu_integration_score environmental_score immigration_score education_priority science_priority healthcare_priority defense_priority economy_priority justice_priority social_welfare_priority environment_priority ideology_label key_positions data_source created_at updated_at",
  politicians: "id external_id name country_code country_name party_name party_abbreviation role jurisdiction continent twitter_handle photo_url birth_year in_office_since committees data_source source_url created_at updated_at wikipedia_url wikipedia_summary biography wikipedia_image_url enriched_at source_attribution entity_id",
  proposal_vote_events: "id proposal_id source_event_id chamber vote_method happened_at result for_count against_count abstain_count absent_count total_eligible total_cast quorum_required quorum_reached source_url created_at updated_at",
  proposal_vote_groups: "id proposal_id event_id source_group_id group_type group_name for_count against_count abstain_count absent_count created_at updated_at",
  proposal_vote_records: "id proposal_id event_id source_record_id politician_id voter_name party vote_position confidence created_at updated_at",
  proposals: "id title official_title status proposal_type jurisdiction country_code country_name vote_date submitted_date sponsors affected_laws evidence_count summary policy_area source_url created_at updated_at entity_id data_source",
  public_affiliations_visible: "id subject_politician_id subject_actor_id affiliation_type affiliation_label affiliation_entity_id affiliation_actor_id claim_text review_status visible data_source source_url source_title trust_level confidence reviewed_at content_hash fetched_at created_at updated_at",
  public_assertion_projections: "assertion_id subject_entity_id predicate object_entity_id object_value valid_from valid_to public_rendering source_uri source_record_id evidence_locator evidence_redistribution publisher_name policy_version canonical_version active published_at superseded_at",
  public_office_compensation: "id country_code country_name jurisdiction chamber_id office_type office_title role_patterns year effective_date date_to period amount annual_amount currency annual_amount_eur source_url source_label source_type trust_level notes created_at updated_at",
} satisfies Record<PublicTable, string>;

const PUBLIC_RELEASE_COLUMN_SETS = Object.fromEntries(
  Object.entries(PUBLIC_RELEASE_COLUMNS).map(([table, columns]) => [table, new Set(columns.split(" "))]),
) as Record<PublicTable, Set<string>>;

export function isPublicReleaseColumn(table: string, name: string): boolean {
  return PUBLIC_TABLE_SET.has(table) && PUBLIC_RELEASE_COLUMN_SETS[table as PublicTable].has(name);
}

export function publicReleaseWhereClause(table: string): string {
  if (!PUBLIC_TABLE_SET.has(table)) throw new Error(`table is not public-release allowlisted: ${table}`);
  return table === "political_events" ? "pending_review IS NOT TRUE" : "TRUE";
}

type ColumnRow = {
  column_name: string;
  data_type: string;
  udt_name: string;
  is_nullable: "YES" | "NO";
  formatted_type: string;
};

export async function exportPublicDatabase(connectionString: string, outputDir: string, schemaVersion: string): Promise<SchemaManifest> {
  const destination = resolve(outputDir);
  await mkdir(join(destination, "tables"), { recursive: true });
  const client = new Client({ connectionString, application_name: "poli-track-release-builder" });
  await client.connect();
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const available = await client.query<{ table_name: string }>(`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = ANY($1::text[])
      UNION
      SELECT table_name FROM information_schema.views
      WHERE table_schema = 'public' AND table_name = ANY($1::text[])
    `, [[...PUBLIC_TABLES]]);
    const names = new Set(available.rows.map((row) => row.table_name));
    for (const required of ["entities", "public_assertion_projections"]) {
      if (!names.has(required)) throw new Error(`required public release table/view is missing: ${required}`);
    }

    const tables: SchemaManifest["tables"] = [];
    for (const table of PUBLIC_TABLES.filter((name) => names.has(name))) {
      const columnsResult = await client.query<ColumnRow>(`
        SELECT c.column_name, c.data_type, c.udt_name, c.is_nullable,
               pg_catalog.format_type(a.atttypid, a.atttypmod) AS formatted_type
        FROM information_schema.columns c
        JOIN pg_catalog.pg_namespace n ON n.nspname = c.table_schema
        JOIN pg_catalog.pg_class cls ON cls.relnamespace = n.oid AND cls.relname = c.table_name
        JOIN pg_catalog.pg_attribute a ON a.attrelid = cls.oid AND a.attname = c.column_name AND a.attnum > 0
        WHERE c.table_schema = 'public' AND c.table_name = $1
        ORDER BY c.ordinal_position
      `, [table]);
      const primaryResult = await client.query<{ column_name: string }>(`
        SELECT a.attname AS column_name
        FROM pg_catalog.pg_index i
        JOIN pg_catalog.pg_class c ON c.oid = i.indrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        JOIN unnest(i.indkey) WITH ORDINALITY AS keys(attnum, ord) ON true
        JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = keys.attnum
        WHERE n.nspname = 'public' AND c.relname = $1 AND i.indisprimary
        ORDER BY keys.ord
      `, [table]);
      const publicColumns = columnsResult.rows.filter((column) => isPublicReleaseColumn(table, column.column_name));
      if (!publicColumns.length) throw new Error(`public release table has no safe columns: ${table}`);
      tables.push({
        name: table,
        columns: publicColumns.map((column) => ({
          name: column.column_name,
          postgres_type: portableType(column),
          nullable: column.is_nullable === "YES",
        })),
        primary_key: primaryResult.rows.map((row) => row.column_name).filter((column) => isPublicReleaseColumn(table, column)),
      });

      const unsorted = join(destination, "tables", `${table}.unsorted-jsonl`);
      const sorted = join(destination, "tables", `${table}.jsonl`);
      const selection = publicColumns.map((column) => quoteIdentifier(column.column_name)).join(", ");
      const stream = client.query(copyTo(`COPY (
        SELECT to_jsonb(row_data)::text
        FROM (SELECT ${selection} FROM public.${quoteIdentifier(table)} WHERE ${publicReleaseWhereClause(table)}) row_data
      ) TO STDOUT`));
      const output = createWriteStream(unsorted, { flags: "wx", encoding: "utf8" });
      for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
        if (!output.write(`${line}\n`)) await new Promise<void>((resolveDrain) => output.once("drain", resolveDrain));
      }
      await new Promise<void>((resolveEnd, reject) => output.end((error?: Error | null) => error ? reject(error) : resolveEnd()));
      await run("sort", ["-o", sorted, unsorted], undefined, { ...process.env, LC_ALL: "C" });
      await rm(unsorted);
    }
    await client.query("COMMIT");
    const manifest = schemaManifestSchema.parse({ format: "poli-track-node-schema-v1", schema_version: schemaVersion, tables });
    await writeFile(join(destination, "schema-version.json.tmp"), `${canonicalJson(manifest)}\n`, { flag: "wx" });
    await rename(join(destination, "schema-version.json.tmp"), join(destination, "schema-version.json"));
    return manifest;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

function quoteIdentifier(value: string): string {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(value)) throw new Error(`unsafe SQL identifier: ${value}`);
  return `"${value}"`;
}

function portableType(column: ColumnRow): SchemaManifest["tables"][number]["columns"][number]["postgres_type"] {
  if (column.data_type === "USER-DEFINED") return "text";
  if (column.data_type === "ARRAY") {
    if (column.udt_name === "_text") return "text[]";
    throw new Error(`unsupported public array type: ${column.formatted_type}`);
  }
  const aliases: Record<string, SchemaManifest["tables"][number]["columns"][number]["postgres_type"]> = {
    "character varying": "text", "character": "text",
  };
  const normalized = aliases[column.data_type] ?? column.data_type;
  const accepted = new Set([
    "bigint", "boolean", "date", "double precision", "integer", "jsonb", "numeric",
    "real", "smallint", "text", "timestamp with time zone", "timestamp without time zone", "uuid",
  ]);
  if (!accepted.has(normalized)) throw new Error(`unsupported public column type: ${column.formatted_type}`);
  return normalized as SchemaManifest["tables"][number]["columns"][number]["postgres_type"];
}
