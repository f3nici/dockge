import { Knex } from "knex";

/**
 * Access levels for API keys. Every key keeps what it could do: read-only keys
 * become "read" and the others "full". read_only stays, and is still written,
 * so that going back to an older version keeps read-only keys read-only.
 * @param knex Knex instance
 */
export async function up(knex: Knex): Promise<void> {
    await knex.schema.alterTable("api_key", (table) => {
        table.string("access", 16).notNullable().defaultTo("read");
    });
    await knex("api_key").where("read_only", false).update({
        access: "full",
    });
}

/**
 * @param knex Knex instance
 */
export async function down(knex: Knex): Promise<void> {
    await knex.schema.alterTable("api_key", (table) => {
        table.dropColumn("access");
    });
}
