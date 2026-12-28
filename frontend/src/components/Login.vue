<template>
    <div class="form-container">
        <div class="login-card shadow-box">
            <img class="login-icon" src="/icon.svg" alt="" width="56" height="56" />
            <h1 class="login-title">Dockge</h1>

            <!-- Second step: the authenticator code, or a recovery code -->
            <form v-if="tokenRequired" @submit.prevent="submit">
                <p class="login-hint">
                    {{ useRecoveryCode ? $t("recoveryCodePrompt") : $t("authenticatorPrompt") }}
                </p>
                <div class="form-floating">
                    <input
                        id="login-token"
                        ref="tokenInput"
                        v-model="token"
                        type="text"
                        class="form-control"
                        :placeholder="$t('Code')"
                        :inputmode="useRecoveryCode ? 'text' : 'numeric'"
                        :autocomplete="useRecoveryCode ? 'off' : 'one-time-code'"
                        required
                    >
                    <label for="login-token">{{ useRecoveryCode ? $t("Recovery code") : $t("Code") }}</label>
                </div>
                <button class="w-100 btn btn-primary mt-3" type="submit" :disabled="processing">
                    {{ $t("Sign in") }}
                </button>
                <div class="login-links">
                    <button type="button" class="btn btn-link" @click="toggleRecovery">
                        {{ useRecoveryCode ? $t("useAuthenticatorCode") : $t("useRecoveryCode") }}
                    </button>
                    <button type="button" class="btn btn-link" @click="back">{{ $t("Back") }}</button>
                </div>
            </form>

            <template v-else>
                <button
                    v-if="passkeysSupported"
                    class="w-100 btn btn-primary"
                    type="button"
                    :disabled="processing"
                    @click="passkeyLogin"
                >
                    <font-awesome-icon icon="key" class="me-2" />
                    {{ $t("signInWithPasskey") }}
                </button>

                <div v-if="passkeysSupported" class="login-divider">
                    <span>{{ $t("orUsePassword") }}</span>
                </div>

                <form @submit.prevent="submit">
                    <div class="form-floating">
                        <input id="floatingInput" v-model="username" type="text" class="form-control" placeholder="Username" autocomplete="username webauthn" maxlength="255" dir="auto" required>
                        <label for="floatingInput">{{ $t("Username") }}</label>
                    </div>

                    <div class="form-floating mt-3">
                        <input id="floatingPassword" v-model="password" type="password" class="form-control" placeholder="Password" autocomplete="current-password" required>
                        <label for="floatingPassword">{{ $t("Password") }}</label>
                    </div>

                    <div class="form-check mb-3 mt-3 d-flex justify-content-center pe-4">
                        <div class="form-check">
                            <input id="remember" v-model="$root.remember" type="checkbox" value="remember-me" class="form-check-input">

                            <label class="form-check-label" for="remember">
                                {{ $t("Remember me") }}
                            </label>
                        </div>
                    </div>
                    <button
                        class="w-100 btn"
                        :class="passkeysSupported ? 'btn-tonal' : 'btn-primary'"
                        type="submit"
                        :disabled="processing"
                    >
                        {{ $t("Sign in") }}
                    </button>
                </form>
            </template>

            <div v-if="res && !res.ok && !(res.tokenRequired && !token)" class="alert alert-danger mt-3" role="alert">
                {{ $t(res.msg) }}
            </div>
        </div>
    </div>
</template>

<script>
import { startAuthentication, browserSupportsWebAuthn } from "@simplewebauthn/browser";

export default {
    data() {
        return {
            processing: false,
            username: "",
            password: "",
            token: "",
            tokenRequired: false,
            useRecoveryCode: false,
            res: null,
            // Passkeys need a secure page (HTTPS, or localhost)
            passkeysSupported: window.isSecureContext && browserSupportsWebAuthn(),
        };
    },

    watch: {
        // A dropped connection means the answer is never coming, so the
        // buttons are given back for another try
        "$root.socketIO.connected"(connected) {
            if (!connected && this.processing) {
                this.processing = false;
                this.res = {
                    ok: false,
                    msg: "connectionLostTryAgain",
                };
            }
        },
    },

    mounted() {
        document.title += " - Login";
    },

    unmounted() {
        document.title = document.title.replace(" - Login", "");
    },

    methods: {
        /**
         * Sign in with the password, and the code when one is asked for
         * @returns {void}
         */
        submit() {
            // A second press, or Enter, before the first has answered
            if (this.processing) {
                return;
            }

            if (!this.$root.socketIO.connected) {
                this.res = {
                    ok: false,
                    msg: "connectionLostTryAgain",
                };
                return;
            }

            this.processing = true;

            this.$root.login(this.username, this.password, (res) => {
                this.processing = false;
                this.res = res;
                if (res.tokenRequired && !this.tokenRequired) {
                    this.tokenRequired = true;
                    this.$nextTick(() => this.$refs.tokenInput?.focus());
                }
            }, this.tokenRequired ? this.token : undefined);
        },

        /**
         * Sign in with a passkey on this device or a phone
         * @returns {Promise<void>}
         */
        async passkeyLogin() {
            if (this.processing) {
                return;
            }
            this.processing = true;
            this.res = null;
            const socket = this.$root.getSocket();
            try {
                const begin = await socket.emitWithAck("passkeyLoginOptions");
                if (!begin.ok) {
                    this.res = begin;
                    return;
                }
                const response = await startAuthentication({ optionsJSON: begin.options });
                const res = await socket.emitWithAck("passkeyLogin", response);
                if (res.ok) {
                    this.$root.acceptToken(res.token);
                } else {
                    this.res = res;
                }
            } catch (e) {
                // Cancelled in the browser's own dialog: nothing to say
                if (e?.name !== "NotAllowedError" && e?.name !== "AbortError") {
                    this.res = {
                        ok: false,
                        msg: "passkeyNotVerified",
                    };
                }
            } finally {
                this.processing = false;
            }
        },

        /**
         * Switch between the app code and a recovery code
         * @returns {void}
         */
        toggleRecovery() {
            this.useRecoveryCode = !this.useRecoveryCode;
            this.token = "";
            this.res = null;
            this.$nextTick(() => this.$refs.tokenInput?.focus());
        },

        /**
         * Back to the username and password
         * @returns {void}
         */
        back() {
            this.tokenRequired = false;
            this.useRecoveryCode = false;
            this.token = "";
            this.password = "";
            this.res = null;
        },
    },
};
</script>

<style lang="scss" scoped>
.form-container {
    display: flex;
    align-items: center;
    // The sign-in sits in <main>, under the header, so 100vh here ran past the
    // bottom of the window and showed a scrollbar. Fill <main>'s own height.
    min-height: calc(100vh - 160px);
    padding: 24px 16px;
}

.login-card {
    width: 100%;
    max-width: 360px;
    margin: auto;
    padding: 32px 24px;
    text-align: center;
}

.login-icon {
    display: block;
    margin: 0 auto 8px;
}

.login-title {
    font-size: 22px;
    font-weight: 600;
    margin-bottom: 24px;
}

.login-hint {
    color: var(--fenici-muted);
    font-size: 14px;
}

.login-divider {
    display: flex;
    align-items: center;
    gap: 12px;
    margin: 20px 0;
    color: var(--fenici-muted);
    font-size: 13px;

    &::before,
    &::after {
        content: "";
        flex: 1;
        border-top: 1px solid var(--fenici-border);
    }
}

.login-links {
    display: flex;
    justify-content: space-between;
    margin-top: 8px;

    .btn-link {
        font-size: 14px;
        padding-left: 0;
        padding-right: 0;
    }
}

.form-floating {
    > label {
        padding-left: 1.3rem;
    }

    > .form-control {
        padding-left: 1.3rem;
    }
}
</style>
