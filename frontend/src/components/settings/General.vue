<template>
    <div>
        <form class="my-4" autocomplete="off" @submit.prevent="saveGeneral">
            <!-- Client side Timezone -->
            <div v-if="false" class="mb-4">
                <label for="timezone" class="form-label">
                    {{ $t("Display Timezone") }}
                </label>
                <select id="timezone" v-model="$root.userTimezone" class="form-select">
                    <option value="auto">
                        {{ $t("Auto") }}: {{ guessTimezone }}
                    </option>
                    <option
                        v-for="(timezone, index) in timezoneList"
                        :key="index"
                        :value="timezone.value"
                    >
                        {{ timezone.name }}
                    </option>
                </select>
            </div>

            <!-- Server Timezone -->
            <div v-if="false" class="mb-4">
                <label for="timezone" class="form-label">
                    {{ $t("Server Timezone") }}
                </label>
                <select id="timezone" v-model="settings.serverTimezone" class="form-select">
                    <option value="UTC">UTC</option>
                    <option
                        v-for="(timezone, index) in timezoneList"
                        :key="index"
                        :value="timezone.value"
                    >
                        {{ timezone.name }}
                    </option>
                </select>
            </div>

            <!-- Primary Hostname -->
            <div class="mb-4">
                <label class="form-label" for="primaryBaseURL">
                    {{ $t("primaryHostname") }}
                </label>

                <div class="input-group mb-3">
                    <input
                        v-model="settings.primaryHostname"
                        class="form-control"
                        :placeholder="$t(`CurrentHostname`)"
                    />
                    <button class="btn btn-outline-primary" type="button" @click="autoGetPrimaryHostname">
                        {{ $t("autoGet") }}
                    </button>
                </div>

                <div class="form-text"></div>
            </div>

            <!-- Auto Update -->
            <div class="mb-4">
                <label class="form-label">{{ $t("autoUpdate") }}</label>

                <div class="form-check form-switch">
                    <input
                        id="autoUpdateEnabled"
                        v-model="settings.autoUpdateEnabled"
                        class="form-check-input"
                        type="checkbox"
                    />
                    <label class="form-check-label" for="autoUpdateEnabled">
                        {{ $t("autoUpdateEnabled") }}
                    </label>
                </div>
                <div class="form-text">{{ $t("autoUpdateDescription") }}</div>

                <template v-if="settings.autoUpdateEnabled">
                    <!-- Schedule -->
                    <div class="mt-3">
                        <label class="form-label" for="autoUpdateCron">
                            {{ $t("autoUpdateSchedule") }}
                        </label>
                        <select v-model="autoUpdatePreset" class="form-select mb-2">
                            <option value="0 4 * * 0">{{ $t("autoUpdateWeekly") }}</option>
                            <option value="0 4 * * *">{{ $t("autoUpdateDaily") }}</option>
                            <option value="0 4 1 * *">{{ $t("autoUpdateMonthly") }}</option>
                            <option value="custom">{{ $t("autoUpdateCustom") }}</option>
                        </select>
                        <input
                            id="autoUpdateCron"
                            v-model="settings.autoUpdateCron"
                            class="form-control"
                            :readonly="autoUpdatePreset !== 'custom'"
                            placeholder="0 4 * * 0"
                        />
                        <!-- eslint-disable-next-line vue/no-v-html -- renders a $t() translation, not user input -->
                        <div class="form-text" v-html="$t('autoUpdateCronHint')"></div>
                        <div v-if="autoUpdateStatus" class="form-text">
                            {{ $t("autoUpdateTimezoneHint", {
                                timezone: autoUpdateStatus.timezone,
                                offset: autoUpdateStatus.timezoneOffset,
                                time: autoUpdateStatus.serverTime,
                            }) }}
                            <template v-if="autoUpdateStatus.nextRun">
                                {{ $t("autoUpdateNextRun", { time: autoUpdateStatus.nextRun }) }}
                            </template>
                        </div>
                    </div>

                    <!-- Default behaviour for stacks without x-dockge.auto-update -->
                    <div class="mt-3">
                        <label class="form-label" for="autoUpdateDefault">
                            {{ $t("autoUpdateDefault") }}
                        </label>
                        <select id="autoUpdateDefault" v-model="settings.autoUpdateDefault" class="form-select">
                            <option value="none">{{ $t("autoUpdateDefaultNone") }}</option>
                            <option value="update">{{ $t("autoUpdateDefaultUpdate") }}</option>
                        </select>
                        <div class="form-text">{{ $t("autoUpdateDefaultHint") }}</div>
                    </div>

                    <!-- Prune -->
                    <div class="form-check form-switch mt-3">
                        <input
                            id="autoUpdatePrune"
                            v-model="settings.autoUpdatePrune"
                            class="form-check-input"
                            type="checkbox"
                        />
                        <label class="form-check-label" for="autoUpdatePrune">
                            {{ $t("autoUpdatePrune") }}
                        </label>
                    </div>
                </template>

                <!-- Update now -->
                <div class="mt-3">
                    <button class="btn btn-normal" type="button" :disabled="autoUpdating" @click="triggerAutoUpdate">
                        <font-awesome-icon v-if="autoUpdating" icon="spinner" spin class="me-1" />
                        <font-awesome-icon v-else icon="cloud-arrow-down" class="me-1" />
                        {{ $t("autoUpdateNow") }}
                    </button>
                    <div class="form-text">{{ $t("autoUpdateNowHint") }}</div>
                </div>
            </div>

            <!-- Trash -->
            <div class="mb-4">
                <label class="form-label" for="trashRetentionDays">
                    {{ $t("trashRetentionDays") }}
                </label>
                <input
                    id="trashRetentionDays"
                    v-model.number="settings.trashRetentionDays"
                    class="form-control"
                    type="number"
                    min="0"
                    max="3650"
                    step="1"
                    placeholder="30"
                />
                <div class="form-text">{{ $t("trashRetentionDaysHint") }}</div>
            </div>

            <!-- Default compose file for new stacks -->
            <div class="mb-4">
                <label class="form-label" for="defaultComposeTemplate">
                    {{ $t("defaultComposeTemplate") }}
                </label>
                <textarea
                    id="defaultComposeTemplate"
                    v-model="settings.defaultComposeTemplate"
                    class="form-control code-textarea"
                    rows="8"
                    spellcheck="false"
                    :placeholder="$t('defaultComposeTemplatePlaceholder')"
                ></textarea>
                <div class="form-text">{{ $t("defaultComposeTemplateHint") }}</div>
            </div>

            <!-- Default compose override file for new stacks -->
            <div class="mb-4">
                <label class="form-label" for="defaultComposeOverrideTemplate">
                    {{ $t("defaultComposeOverrideTemplate") }}
                </label>
                <textarea
                    id="defaultComposeOverrideTemplate"
                    v-model="settings.defaultComposeOverrideTemplate"
                    class="form-control code-textarea"
                    rows="6"
                    spellcheck="false"
                    :placeholder="$t('defaultComposeOverrideTemplatePlaceholder')"
                ></textarea>
                <div class="form-text">{{ $t("defaultComposeOverrideTemplateHint") }}</div>
            </div>

            <!-- Save Button -->
            <div>
                <button class="btn btn-primary" type="submit">
                    {{ $t("Save") }}
                </button>
            </div>
        </form>
    </div>
</template>

<script>

import dayjs from "dayjs";
import { timezoneList } from "../../util-frontend";
import { AUTO_UPDATE_DEFAULT, AUTO_UPDATE_DEFAULT_CRON } from "../../../../common/util-common";

export default {
    components: {

    },

    data() {
        return {
            timezoneList: timezoneList(),
            autoUpdating: false,
            // Set once the user explicitly picks "Custom cron expression", so the
            // input stays editable even while the value still matches a preset.
            customCron: false,
            // Server timezone / next run, fetched from the backend
            autoUpdateStatus: null,
        };
    },

    computed: {
        settings() {
            return this.$parent.$parent.$parent.settings;
        },
        /**
         * Maps the stored cron expression to one of the preset options, or
         * "custom" when it does not match a known preset or the user picked
         * "custom" explicitly.
         */
        autoUpdatePreset: {
            get() {
                const presets = [ "0 4 * * 0", "0 4 * * *", "0 4 1 * *" ];
                if (!this.customCron && presets.includes(this.settings.autoUpdateCron)) {
                    return this.settings.autoUpdateCron;
                }
                return "custom";
            },
            set(value) {
                if (value === "custom") {
                    this.customCron = true;
                } else {
                    this.customCron = false;
                    this.settings.autoUpdateCron = value;
                }
            },
        },
        saveSettings() {
            return this.$parent.$parent.$parent.saveSettings;
        },
        settingsLoaded() {
            return this.$parent.$parent.$parent.settingsLoaded;
        },
        guessTimezone() {
            return dayjs.tz.guess();
        }
    },

    watch: {
        "settings.autoUpdateEnabled"(enabled) {
            // Seed sensible defaults the first time auto update is switched on
            if (enabled && !this.settings.autoUpdateCron) {
                this.settings.autoUpdateCron = AUTO_UPDATE_DEFAULT_CRON;
            }
            if (enabled && !this.settings.autoUpdateDefault) {
                this.settings.autoUpdateDefault = AUTO_UPDATE_DEFAULT;
            }
        },
    },

    mounted() {
        this.loadAutoUpdateStatus();
    },

    methods: {
        /** Save the settings */
        saveGeneral() {
            localStorage.timezone = this.$root.userTimezone;
            // The schedule may have changed, so refresh the next run time afterwards
            this.saveSettings(() => this.loadAutoUpdateStatus());
        },
        /** Load the server timezone and the next scheduled auto update run */
        loadAutoUpdateStatus() {
            this.$root.getSocket().emit("getAutoUpdateStatus", (res) => {
                if (res.ok) {
                    this.autoUpdateStatus = res;
                }
            });
        },
        /** Get the base URL of the application */
        autoGetPrimaryHostname() {
            this.settings.primaryHostname = location.hostname;
        },
        /** Trigger an auto update run immediately */
        triggerAutoUpdate() {
            this.autoUpdating = true;
            this.$root.getSocket().emit("triggerAutoUpdate", (res) => {
                this.autoUpdating = false;
                this.$root.toastRes(res);
            });
        },
    },
};
</script>

<style scoped lang="scss">
.code-textarea {
    font-family: "JetBrains Mono", monospace;
    font-size: 0.85rem;
    // A compose file is read line by line, so let long lines run off the side
    // rather than wrapping into something that no longer looks like YAML
    white-space: pre;
    overflow-wrap: normal;
    overflow-x: auto;
}
</style>
