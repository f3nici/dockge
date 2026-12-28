<template>
    <div>
        <!-- Passkeys -->
        <h5 class="my-4 settings-subheading">{{ $t("Passkeys") }}</h5>
        <p class="form-text">{{ $t("passkeysDescription") }}</p>

        <ul v-if="passkeys.length" class="list-group mb-3">
            <li v-for="passkey in passkeys" :key="passkey.id" class="list-group-item d-flex align-items-center">
                <div class="flex-grow-1">
                    <div class="user-text" dir="auto">{{ passkey.name }}</div>
                    <div class="form-text mt-0">
                        {{ $t("passkeyAdded", [ formatDate(passkey.createdAt) ]) }}
                        <template v-if="passkey.lastUsedAt">
                            · {{ $t("passkeyLastUsed", [ formatDate(passkey.lastUsedAt) ]) }}
                        </template>
                    </div>
                </div>
                <button class="btn btn-outline-danger btn-sm" type="button" @click="start('remove', passkey.id)">
                    {{ $t("Remove") }}
                </button>
            </li>
        </ul>

        <p v-if="!passkeysSupported" class="form-text">{{ $t("passkeysNeedHttps") }}</p>
        <button
            v-else-if="action !== 'add'"
            class="btn btn-tonal mb-2"
            type="button"
            @click="start('add')"
        >
            <font-awesome-icon icon="plus" class="me-1" />
            {{ $t("addPasskey") }}
        </button>

        <form v-if="action === 'add'" class="mb-3" @submit.prevent="addPasskey">
            <div class="mb-3">
                <label for="passkey-name" class="form-label">{{ $t("passkeyName") }}</label>
                <input id="passkey-name" v-model="passkeyName" type="text" class="form-control" maxlength="100" dir="auto" :placeholder="$t('passkeyNamePlaceholder')" />
            </div>
            <div class="mb-3">
                <label for="passkey-password" class="form-label">{{ $t("Current Password") }}</label>
                <input id="passkey-password" v-model="currentPassword" type="password" class="form-control" autocomplete="current-password" required />
            </div>
            <button class="btn btn-primary me-2" type="submit" :disabled="processing">{{ $t("Continue") }}</button>
            <button class="btn btn-secondary" type="button" @click="cancel">{{ $t("Cancel") }}</button>
        </form>

        <form v-if="action === 'remove'" class="mb-3" @submit.prevent="removePasskey">
            <p>{{ $t("removePasskeyConfirm", [ pendingName ]) }}</p>
            <div class="mb-3">
                <label for="remove-password" class="form-label">{{ $t("Current Password") }}</label>
                <input id="remove-password" v-model="currentPassword" type="password" class="form-control" autocomplete="current-password" required />
            </div>
            <button class="btn btn-danger me-2" type="submit" :disabled="processing">{{ $t("Remove") }}</button>
            <button class="btn btn-secondary" type="button" @click="cancel">{{ $t("Cancel") }}</button>
        </form>

        <!-- Authenticator code -->
        <h5 class="my-4 settings-subheading">{{ $t("Authenticator code") }}</h5>
        <p class="form-text">{{ $t("authenticatorDescription") }}</p>

        <template v-if="recoveryCodes.length">
            <div class="alert alert-warning">{{ $t("recoveryCodesOnce") }}</div>
            <pre class="recovery-codes">{{ recoveryCodes.join("\n") }}</pre>
            <button class="btn btn-primary" type="button" @click="recoveryCodes = []">{{ $t("recoveryCodesSaved") }}</button>
        </template>

        <template v-else-if="authenticator.enabled">
            <p>
                <span class="badge bg-success me-2">{{ $t("On") }}</span>
                {{ $t("recoveryCodesLeft", [ authenticator.recoveryCodesLeft ]) }}
            </p>
            <button v-if="action !== 'totpOff'" class="btn btn-outline-danger" type="button" @click="start('totpOff')">
                {{ $t("turnOff") }}
            </button>
            <form v-else @submit.prevent="turnOff">
                <div class="mb-3">
                    <label for="totp-off-password" class="form-label">{{ $t("Current Password") }}</label>
                    <input id="totp-off-password" v-model="currentPassword" type="password" class="form-control" autocomplete="current-password" required />
                </div>
                <button class="btn btn-danger me-2" type="submit" :disabled="processing">{{ $t("turnOff") }}</button>
                <button class="btn btn-secondary" type="button" @click="cancel">{{ $t("Cancel") }}</button>
            </form>
        </template>

        <template v-else>
            <button v-if="action !== 'totpOn' && !setup" class="btn btn-tonal" type="button" @click="start('totpOn')">
                {{ $t("turnOn") }}
            </button>

            <form v-if="action === 'totpOn' && !setup" @submit.prevent="beginAuthenticator">
                <div class="mb-3">
                    <label for="totp-on-password" class="form-label">{{ $t("Current Password") }}</label>
                    <input id="totp-on-password" v-model="currentPassword" type="password" class="form-control" autocomplete="current-password" required />
                </div>
                <button class="btn btn-primary me-2" type="submit" :disabled="processing">{{ $t("Continue") }}</button>
                <button class="btn btn-secondary" type="button" @click="cancel">{{ $t("Cancel") }}</button>
            </form>

            <form v-if="setup" @submit.prevent="confirmAuthenticator">
                <p>{{ $t("authenticatorScan") }}</p>
                <img v-if="qrCode" :src="qrCode" class="totp-qr mb-2" width="200" height="200" :alt="$t('authenticatorQr')" />
                <p class="form-text">{{ $t("authenticatorKey") }} <code class="totp-secret">{{ setup.secret }}</code></p>
                <div class="mb-3">
                    <label for="totp-confirm" class="form-label">{{ $t("Code") }}</label>
                    <input id="totp-confirm" v-model="code" type="text" class="form-control totp-input" inputmode="numeric" autocomplete="one-time-code" required />
                </div>
                <button class="btn btn-primary me-2" type="submit" :disabled="processing">{{ $t("turnOn") }}</button>
                <button class="btn btn-secondary" type="button" @click="cancel">{{ $t("Cancel") }}</button>
            </form>
        </template>
        <p class="form-text mt-3">{{ $t("authenticatorAgents") }}</p>
    </div>
</template>

<script>
import QRCode from "qrcode";
import { startRegistration, browserSupportsWebAuthn } from "@simplewebauthn/browser";

export default {
    data() {
        return {
            passkeys: [],
            authenticator: {
                enabled: false,
                recoveryCodesLeft: 0,
            },
            // Passkeys need a secure page (HTTPS, or localhost)
            passkeysSupported: window.isSecureContext && browserSupportsWebAuthn(),
            action: null,
            pendingId: null,
            passkeyName: "",
            currentPassword: "",
            setup: null,
            qrCode: "",
            code: "",
            recoveryCodes: [],
            processing: false,
        };
    },

    computed: {
        pendingName() {
            return this.passkeys.find((p) => p.id === this.pendingId)?.name ?? "";
        },
    },

    mounted() {
        this.load();
    },

    methods: {
        /**
         * @param {string} event Socket event
         * @param {...unknown} args Its arguments
         * @returns {Promise<object>} The reply
         */
        emit(event, ...args) {
            return this.$root.getSocket().emitWithAck(event, ...args);
        },

        /** @returns {Promise<void>} */
        async load() {
            const res = await this.emit("getAccountSecurity");
            if (res.ok) {
                this.passkeys = res.passkeys;
                this.authenticator = res.authenticator;
            }
        },

        /**
         * @param {string} iso ISO date
         * @returns {string} The date in Dockge's configured time zone
         */
        formatDate(iso) {
            return this.$root.formatServerTime(iso, "YYYY-MM-DD");
        },

        /**
         * @param {string} action What is being started
         * @param {number} id The passkey, for a removal
         * @returns {void}
         */
        start(action, id = null) {
            this.cancel();
            this.action = action;
            this.pendingId = id;
        },

        /** @returns {void} */
        cancel() {
            this.action = null;
            this.pendingId = null;
            this.passkeyName = "";
            this.currentPassword = "";
            this.setup = null;
            this.qrCode = "";
            this.code = "";
        },

        /**
         * @param {Function} work What to do
         * @returns {Promise<void>}
         */
        async run(work) {
            this.processing = true;
            try {
                await work();
            } catch (e) {
                if (e?.name !== "NotAllowedError" && e?.name !== "AbortError") {
                    this.$root.toastError(e?.message ?? String(e));
                }
            } finally {
                this.processing = false;
            }
        },

        /** @returns {Promise<void>} */
        addPasskey() {
            return this.run(async () => {
                const begin = await this.emit("passkeyRegisterOptions", this.currentPassword);
                if (!begin.ok) {
                    this.$root.toastRes(begin);
                    return;
                }
                const response = await startRegistration({ optionsJSON: begin.options });
                const res = await this.emit("passkeyRegister", response, this.passkeyName);
                if (!res.ok) {
                    this.$root.toastRes(res);
                    return;
                }
                this.$root.toastSuccess(this.$t("passkeyAddedToast"));
                this.cancel();
                await this.load();
            });
        },

        /** @returns {Promise<void>} */
        removePasskey() {
            return this.run(async () => {
                const res = await this.emit("passkeyDelete", this.pendingId, this.currentPassword);
                if (!res.ok) {
                    this.$root.toastRes(res);
                    return;
                }
                this.$root.toastSuccess(this.$t("passkeyRemovedToast"));
                this.cancel();
                await this.load();
            });
        },

        /** @returns {Promise<void>} */
        beginAuthenticator() {
            return this.run(async () => {
                const res = await this.emit("authenticatorBegin", this.currentPassword);
                if (!res.ok) {
                    this.$root.toastRes(res);
                    return;
                }
                this.currentPassword = "";
                this.setup = {
                    secret: res.secret,
                    uri: res.uri,
                };
                this.qrCode = await QRCode.toDataURL(res.uri, {
                    margin: 1,
                    width: 200,
                });
            });
        },

        /** @returns {Promise<void>} */
        confirmAuthenticator() {
            return this.run(async () => {
                const res = await this.emit("authenticatorConfirm", this.code);
                if (!res.ok) {
                    this.$root.toastRes(res);
                    return;
                }
                this.cancel();
                this.recoveryCodes = res.recoveryCodes;
                await this.load();
            });
        },

        /** @returns {Promise<void>} */
        turnOff() {
            return this.run(async () => {
                const res = await this.emit("authenticatorDisable", this.currentPassword);
                if (!res.ok) {
                    this.$root.toastRes(res);
                    return;
                }
                this.$root.toastSuccess(this.$t("authenticatorOffToast"));
                this.cancel();
                await this.load();
            });
        },
    },
};
</script>

<style lang="scss" scoped>
.totp-qr {
    display: block;
    border-radius: 12px;
    background: #fff;
}

.totp-secret {
    word-break: break-all;
}

.totp-input {
    max-width: 200px;
}

.recovery-codes {
    padding: 12px 16px;
    border-radius: 12px;
    background: var(--fenici-raised);
    color: var(--fenici-text);
    font-size: 15px;
}
</style>
