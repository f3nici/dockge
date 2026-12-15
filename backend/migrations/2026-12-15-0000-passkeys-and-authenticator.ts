import { Knex } from "knex";

/**
 * Passkeys and the optional authenticator code (STANDARDS.md section 4).
 *
 * New column names, not the old twofa_* ones: those were dropped because an
 * account left with twofa_status set could not log in, and reusing the names
 * would make a database restored from before that drop mean something else.
 * @param knex Knex instance
 */
export async function up(knex: Knex): Promise<void> {
    await knex.schema.createTable("webauthn_credential", (table) => {
        table.increments("id");
        table.integer("user_id").unsigned().notNullable()
            .references("id").inTable("user").onDelete("CASCADE");
        table.string("credential_id", 1024).notNullable().unique();
        table.text("public_key").notNullable();
        table.bigInteger("counter").notNullable().defaultTo(0);
        table.string("transports", 255);
        table.string("device_type", 32);
        table.boolean("backed_up").notNullable().defaultTo(false);
        table.string("name", 255).notNullable();
        table.string("created_at", 50).notNullable();
        table.string("last_used_at", 50);
    });

    await knex.schema.table("user", (table) => {
        table.text("totp_secret");
        table.boolean("totp_enabled").notNullable().defaultTo(false);
        table.bigInteger("totp_last_step");
        table.text("totp_recovery_codes");
    });
}

/**
 * @param knex Knex instance
 */
export async function down(knex: Knex): Promise<void> {
    for (const column of [ "totp_secret", "totp_enabled", "totp_last_step", "totp_recovery_codes" ]) {
        if (await knex.schema.hasColumn("user", column)) {
            await knex.schema.table("user", (table) => {
                table.dropColumn(column);
            });
        }
    }
    await knex.schema.dropTableIfExists("webauthn_credential");
}
