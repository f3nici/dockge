<template>
    <div class="my-4">
        <p class="form-text">{{ $t("trashDescription") }}</p>

        <div v-for="endpoint in endpoints" :key="endpoint" class="mb-4 trash-endpoint">
            <div class="d-flex justify-content-between align-items-center mb-2">
                <strong class="user-text" dir="auto">{{ $root.getAgentName(endpoint) }}</strong>
                <div class="d-flex gap-2">
                    <button
                        class="btn btn-sm btn-outline-primary"
                        type="button"
                        :disabled="state(endpoint).loading"
                        @click="load(endpoint)"
                    >
                        <font-awesome-icon icon="arrows-rotate" :spin="state(endpoint).loading" />
                        {{ $t("registryRefresh") }}
                    </button>
                    <button
                        class="btn btn-sm btn-outline-danger"
                        type="button"
                        :disabled="state(endpoint).busy || state(endpoint).items.length === 0"
                        @click="confirmEmpty = endpoint"
                    >
                        {{ $t("trashEmpty") }}
                    </button>
                </div>
            </div>

            <div v-if="state(endpoint).error" class="form-text text-danger">{{ state(endpoint).error }}</div>

            <template v-else-if="state(endpoint).loaded">
                <div class="form-text mb-2">
                    <template v-if="state(endpoint).retentionDays > 0">
                        {{ $t("trashRetentionInfo", { days: state(endpoint).retentionDays }) }}
                    </template>
                    <template v-else>
                        {{ $t("trashOff") }}
                    </template>
                </div>

                <div v-if="state(endpoint).items.length === 0" class="form-text">
                    {{ $t("trashNoItems") }}
                </div>

                <div v-for="item in state(endpoint).items" :key="item.id" class="trash-item d-flex justify-content-between align-items-center">
                    <div>
                        <div class="fw-semibold">{{ item.name }}</div>
                        <div class="form-text mt-0">
                            {{ $t("trashDeletedAt", { time: formatTime(item.deletedAt) }) }}
                            <template v-if="item.expiresAt">
                                · {{ $t("trashExpiresAt", { time: formatTime(item.expiresAt) }) }}
                            </template>
                        </div>
                    </div>
                    <div class="d-flex gap-2">
                        <button
                            class="btn btn-sm btn-outline-primary"
                            type="button"
                            :disabled="state(endpoint).busy"
                            @click="restore(endpoint, item)"
                        >
                            {{ $t("trashRestore") }}
                        </button>
                        <button
                            class="btn btn-sm btn-outline-danger"
                            type="button"
                            :disabled="state(endpoint).busy"
                            @click="confirmDelete = { endpoint, item }"
                        >
                            {{ $t("trashDeleteForever") }}
                        </button>
                    </div>
                </div>
            </template>

            <div v-else class="form-text">{{ $t("registryLoading") }}</div>
        </div>

        <BModal
            :modelValue="confirmDelete !== null"
            :cancelTitle="$t('cancel')"
            :okTitle="$t('trashDeleteForever')"
            okVariant="danger"
            @update:model-value="(v) => { if (!v) confirmDelete = null; }"
            @ok="removeConfirmed"
        >
            {{ $t("trashDeleteForeverMsg", { name: confirmDelete?.item.name ?? "" }) }}
        </BModal>

        <BModal
            :modelValue="confirmEmpty !== null"
            :cancelTitle="$t('cancel')"
            :okTitle="$t('trashEmpty')"
            okVariant="danger"
            @update:model-value="(v) => { if (!v) confirmEmpty = null; }"
            @ok="emptyConfirmed"
        >
            {{ $t("trashEmptyMsg") }}
        </BModal>
    </div>
</template>

<script>
import { BModal } from "bootstrap-vue-next";

/** An agent older than 2.4.0 never answers the trash events */
const AGENT_TIMEOUT_MS = 10000;

export default {
    components: {
        BModal,
    },

    data() {
        return {
            // Per endpoint: { loading, loaded, busy, error, retentionDays, items }
            trash: {},
            confirmDelete: null,
            confirmEmpty: null,
        };
    },

    computed: {
        endpoints() {
            const endpoints = Object.keys(this.$root.agentList);
            if (!endpoints.includes("")) {
                endpoints.unshift("");
            }
            return endpoints.filter((endpoint) => endpoint === "" || this.$root.agentStatusList[endpoint] === "online");
        },
    },

    watch: {
        endpoints: {
            handler(endpoints) {
                for (const endpoint of endpoints) {
                    if (!this.trash[endpoint]) {
                        this.load(endpoint);
                    }
                }
            },
            immediate: true,
        },
    },

    methods: {
        /**
         * The state of one endpoint's trash
         * @param {string} endpoint The endpoint
         * @returns {object} Its state
         */
        state(endpoint) {
            if (!this.trash[endpoint]) {
                this.trash[endpoint] = {
                    loading: false,
                    loaded: false,
                    busy: false,
                    error: "",
                    retentionDays: 0,
                    items: [],
                };
            }
            return this.trash[endpoint];
        },

        /**
         * Ask an endpoint for its trash
         * @param {string} endpoint The endpoint
         */
        load(endpoint) {
            const state = this.state(endpoint);
            state.loading = true;
            state.error = "";

            let answered = false;
            const timer = setTimeout(() => {
                if (!answered) {
                    answered = true;
                    state.loading = false;
                    state.error = this.$t("trashAgentTooOld");
                }
            }, AGENT_TIMEOUT_MS);

            this.$root.emitAgent(endpoint, "getTrash", (res) => {
                if (answered) {
                    return;
                }
                answered = true;
                clearTimeout(timer);
                state.loading = false;

                if (res.ok) {
                    state.loaded = true;
                    state.retentionDays = res.retentionDays;
                    state.items = res.items;
                } else {
                    state.error = res.msg;
                }
            });
        },

        /**
         * Put a stack back where it was
         * @param {string} endpoint The endpoint
         * @param {object} item The trash item
         */
        restore(endpoint, item) {
            const state = this.state(endpoint);
            state.busy = true;
            this.$root.emitAgent(endpoint, "restoreTrash", item.id, (res) => {
                state.busy = false;
                this.$root.toastRes(res);
                this.load(endpoint);
            });
        },

        /** Remove the item picked in the dialog for good */
        removeConfirmed() {
            const { endpoint, item } = this.confirmDelete;
            this.confirmDelete = null;
            const state = this.state(endpoint);
            state.busy = true;
            this.$root.emitAgent(endpoint, "deleteTrash", item.id, (res) => {
                state.busy = false;
                this.$root.toastRes(res);
                this.load(endpoint);
            });
        },

        /** Empty the trash picked in the dialog */
        emptyConfirmed() {
            const endpoint = this.confirmEmpty;
            this.confirmEmpty = null;
            const state = this.state(endpoint);
            state.busy = true;
            this.$root.emitAgent(endpoint, "emptyTrash", (res) => {
                state.busy = false;
                this.$root.toastRes(res);
                this.load(endpoint);
            });
        },

        /**
         * A time for display
         * @param {number} ms Milliseconds since the epoch
         * @returns {string} The time in Dockge's configured time zone
         */
        formatTime(ms) {
            return this.$root.formatServerTime(ms);
        },
    },
};
</script>

<style scoped lang="scss">
.trash-item {
    padding: 0.5rem 0;
    border-bottom: 1px solid rgba(128, 128, 128, 0.2);
    gap: 1rem;
}
</style>
