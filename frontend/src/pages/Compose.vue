<template>
    <transition name="slide-fade" appear>
        <div>
            <h1 v-if="isAdd" class="mb-3">{{ $t("compose") }}</h1>
            <h1 v-else class="mb-3">
                <Uptime :stack="stack" :pill="true" /> {{ stack.name }}
                <span v-if="agentCount > 1 && endpoint !== ''" class="agent-name">
                    (<bdi class="user-text">{{ agentName }}</bdi>)
                </span>
            </h1>

            <div v-if="stack.isManagedByDockge" class="mb-3">
                <BButtonGroup class="me-2">
                    <button v-if="isEditMode" class="btn btn-primary me-1" data-toggle="tooltip" :title="$t('tooltipStackDeploy')" :disabled="processing" @click="deployStack">
                        <font-awesome-icon icon="rocket" class="me-1" />
                        {{ $t("deployStack") }}
                    </button>

                    <button v-if="isEditMode" class="btn btn-normal me-1" data-toggle="tooltip" :title="$t('tooltipStackSave')" :disabled="processing" @click="saveStack">
                        <font-awesome-icon icon="save" class="me-1" />
                        {{ $t("saveStackDraft") }}
                    </button>

                    <button v-if="!isEditMode" class="btn btn-secondary me-1" data-toggle="tooltip" :title="$t('tooltipStackEdit')" :disabled="processing" @click="enableEditMode">
                        <font-awesome-icon icon="pen" class="me-1" />
                        <span class="d-none d-xl-inline">{{ $t("editStack") }}</span>
                    </button>

                    <button v-if="!isEditMode && (hasExitedServices || hasInactiveServices || !stack.started)" class="btn btn-primary me-1" data-toggle="tooltip" :title="$t('tooltipStackStart')" :disabled="processing" @click="startStack">
                        <font-awesome-icon icon="play" class="me-1" />
                        <span class="d-none d-xl-inline">{{ $t("startStack") }}</span>
                    </button>

                    <button v-if="!isEditMode && hasRunningServices" class="btn btn-normal me-1" data-toggle="tooltip" :title="$t('tooltipStackRestart')" :disabled="processing" @click="restartStack">
                        <font-awesome-icon icon="rotate" class="me-1" />
                        <span class="d-none d-xl-inline">{{ $t("restartStack") }}</span>
                    </button>

                    <button v-if="!isEditMode" class="btn btn-normal me-1" data-toggle="tooltip" :title="$t('tooltipCheckImageUpdates')" :disabled="processing || checkingImageUpdates" @click="checkImageUpdates">
                        <font-awesome-icon icon="arrows-rotate" :spin="checkingImageUpdates" class="me-1" />
                        <span class="d-none d-xl-inline">{{ $t("checkForUpdates") }}</span>
                    </button>

                    <button v-if="!isEditMode" class="btn me-1" data-toggle="tooltip" :title="$t('tooltipStackUpdate')" :class="stack.imageUpdatesAvailable ? 'btn-info' : 'btn-normal'" :disabled="processing" @click="showUpdateDialog = true">
                        <font-awesome-icon icon="cloud-arrow-down" class="me-1" />
                        <span class="d-none d-xl-inline">{{ $t("updateStack") }}</span>
                    </button>

                    <BModal v-model="showUpdateDialog" :title="$t('updateStack')" :close-on-esc="true" @show="resetUpdateDialog" @hidden="resetUpdateDialog">
                        <!-- eslint-disable-next-line vue/no-v-html -- renders a $t() translation, not user input -->
                        <p class="mb-3" v-html="$t('updateStackMsg')"></p>

                        <BForm>
                            <!-- eslint-disable-next-line vue/no-v-html -- renders a $t() translation, not user input -->
                            <BFormCheckbox v-model="updateDialogData.pruneAfterUpdate" switch><span v-html="$t('pruneAfterUpdate')"></span></BFormCheckbox>
                            <div style="margin-left: 2.5rem;">
                                <!-- eslint-disable-next-line vue/no-v-html -- renders a $t() translation, not user input -->
                                <BFormCheckbox v-model="updateDialogData.pruneAllAfterUpdate" :checked="updateDialogData.pruneAfterUpdate && updateDialogData.pruneAllAfterUpdate" :disabled="!updateDialogData.pruneAfterUpdate"><span v-html="$t('pruneAllAfterUpdate')"></span></BFormCheckbox>
                            </div>
                        </BForm>

                        <template #footer>
                            <button class="btn btn-primary" @click="updateStack">
                                <font-awesome-icon icon="cloud-arrow-down" class="me-1" />{{ $t("updateStack") }}
                            </button>
                        </template>
                    </BModal>

                    <button v-if="!isEditMode && hasRunningServices" class="btn btn-normal me-1" data-toggle="tooltip" :title="$t('tooltipStackStop')" :disabled="processing" @click="stopStack">
                        <font-awesome-icon icon="stop" class="me-1" />
                        <span class="d-none d-xl-inline">{{ $t("stopStack") }}</span>
                    </button>

                    <BDropdown menu-class="compose-dropdown-menu" right text="" variant="dark" :disabled="processing">
                        <BDropdownItem link-class="compose-dropdown-item-normal mb-1" @click="downStack">
                            <font-awesome-icon icon="stop" class="me-1" />
                            <span>{{ $t("downStack") }}</span>
                        </BDropdownItem>
                        <BDropdownItem link-class="compose-dropdown-item-danger" @click="showDeleteDialog = !showDeleteDialog">
                            <font-awesome-icon icon="trash" class="me-1" />
                            <span>{{ $t("deleteStack") }}</span>
                        </BDropdownItem>
                    </BDropdown>
                </BButtonGroup>

                <button v-if="isEditMode && !isAdd" class="btn btn-normal" data-toggle="tooltip" :title="$t('tooltipStackDiscard')" :disabled="processing" @click="discardStack">{{ $t("discardStack") }}</button>
            </div>

            <!-- Tags -->
            <div v-if="!isAdd" class="mb-3 tags-container">
                <label class="form-label mb-1" style="font-size: 12px; font-weight: 500; color: #888;">
                    <font-awesome-icon icon="folder" class="me-1" />Tags
                </label>
                <div class="d-flex align-items-start gap-2">
                    <div class="d-flex flex-wrap gap-1 flex-grow-1">
                        <span v-for="(tag, index) in stack.tags" :key="index" class="badge bg-info d-flex align-items-center gap-1">
                            <span class="user-text" dir="auto">{{ tag }}</span>
                            <font-awesome-icon icon="times" class="tag-remove" @click="removeTag(index)" />
                        </span>
                        <span v-if="!stack.tags || stack.tags.length === 0" class="text-muted" style="font-size: 12px;">No tags</span>
                    </div>
                    <button class="btn btn-sm btn-outline-secondary" @click="showTagInput = !showTagInput">
                        <font-awesome-icon :icon="showTagInput ? 'times' : 'plus'" />
                    </button>
                </div>
                <div v-if="showTagInput" class="mt-2">
                    <div class="input-group input-group-sm">
                        <input
                            v-model="newTag"
                            type="text"
                            class="form-control"
                            maxlength="64"
                            dir="auto"
                            placeholder="Enter tag name..."
                            @keyup.enter="addTag"
                        />
                        <button class="btn btn-primary" @click="addTag">Add</button>
                    </div>
                </div>
            </div>

            <!-- Notes, near the top: someone took the trouble to write them, so
                 they are likely worth reading before anything else -->
            <div v-if="!isEditMode && notes" class="mb-3">
                <label class="form-label mb-1" style="font-size: 12px; font-weight: 500; color: #888;">
                    <font-awesome-icon icon="note-sticky" class="me-1" />{{ $t("notes") }}
                </label>
                <div class="shadow-box stack-notes">{{ notes }}</div>
            </div>

            <!-- URLs -->
            <div v-if="urls.length > 0" class="mb-3">
                <a v-for="(serviceUrl, index) in urls" :key="index" target="_blank" :href="serviceUrl.url">
                    <span class="badge bg-secondary text-truncate me-2" style="max-width: 100%;">{{ serviceUrl.display }}</span>
                </a>
            </div>

            <ProgressTerminal ref="progressTerminal" :name="terminalName" :endpoint="endpoint" :status="runningAction ? $t(runningAction) : ''" />

            <!-- Combined Terminal Output (full width, above the containers/editor) -->
            <div v-if="stack.isManagedByDockge && fullWidthLog" v-show="!isEditMode" class="mt-3">
                <h4 class="mb-3">{{ $t("log") }}</h4>
                <Terminal
                    ref="combinedTerminal"
                    class="mb-3 terminal"
                    filterable
                    :name="combinedTerminalName"
                    :endpoint="endpoint"
                    :rows="combinedTerminalRows"
                    :cols="combinedTerminalCols"
                    style="height: 400px;"
                ></Terminal>
            </div>

            <div v-if="stack.isManagedByDockge" class="row mt-3">
                <div class="col-xl-6">
                    <!-- General -->
                    <div v-if="isAdd">
                        <h4 class="mb-3">{{ $t("general") }}</h4>
                        <div class="shadow-box big-padding mb-3">
                            <!-- Stack Name -->
                            <div>
                                <label for="name" class="form-label">{{ $t("stackName") }}</label>
                                <input id="name" v-model="stack.name" type="text" class="form-control" required @blur="stackNameToLowercase">
                                <div class="form-text">{{ $t("Lowercase only") }}</div>
                            </div>

                            <!-- Endpoint -->
                            <div class="mt-3">
                                <label for="name" class="form-label">{{ $t("dockgeAgent") }}</label>
                                <select v-model="stack.endpoint" class="form-select">
                                    <option v-for="(agent, agentEndpoint) in agentList" :key="agentEndpoint" :value="agentEndpoint" :disabled="agentStatusList[agentEndpoint] != 'online'">
                                        {{ (agent.name !== '') ? agent.name : agent.url || "Master" }} ({{ agentStatusList[agentEndpoint] }})
                                    </option>
                                </select>
                            </div>
                        </div>
                    </div>

                    <!-- Containers -->
                    <h4 class="mb-3">{{ $t("container", 2) }}</h4>

                    <div v-if="isEditMode" class="input-group mb-3">
                        <input
                            v-model="newContainerName"
                            :placeholder="$t(`New Container Name...`)"
                            class="form-control"
                            @keyup.enter="addContainer"
                        />
                        <button class="btn btn-primary" @click="addContainer">
                            {{ $t("addContainer") }}
                        </button>
                    </div>

                    <div ref="containerList">
                        <Container
                            v-for="(service, name) in displayedServices"
                            :key="name"
                            :name="name"
                            :is-edit-mode="isEditMode"
                            :service="getServiceData(name)"
                            :stats="getServiceStats(name)"
                        />
                    </div>

                    <!-- General -->
                    <div v-if="isEditMode">
                        <h4 class="mb-3">{{ $t("extra") }}</h4>
                        <div class="shadow-box big-padding mb-3">
                            <!-- URLs -->
                            <div class="mb-4">
                                <label class="form-label">
                                    {{ $t("url", 2) }}
                                </label>
                                <ArrayInput :composeArray="composeDocument.xDockge.urls" :display-name="$t('url')" placeholder="https://" />
                            </div>

                            <!-- Notes -->
                            <div class="mb-2">
                                <label class="form-label" for="stackNotes">
                                    {{ $t("notes") }}
                                </label>
                                <textarea
                                    id="stackNotes"
                                    v-model="notes"
                                    class="form-control"
                                    rows="4"
                                    :placeholder="$t('notesPlaceholder')"
                                ></textarea>
                                <div class="form-text">{{ $t("notesHint") }}</div>
                            </div>
                        </div>
                    </div>

                    <!-- Combined Terminal Output (inline, next to the editor) -->
                    <div v-if="!fullWidthLog" v-show="!isEditMode">
                        <h4 class="mb-3">{{ $t("log") }}</h4>
                        <Terminal
                            ref="combinedTerminal"
                            class="mb-3 terminal"
                            filterable
                            :name="combinedTerminalName"
                            :endpoint="endpoint"
                            :rows="combinedTerminalRows"
                            :cols="combinedTerminalCols"
                            style="height: 315px;"
                        ></Terminal>
                    </div>
                </div>
                <div class="col-xl-6">
                    <!-- Auto Update (per-stack, stored in the compose file as
                         x-dockge.auto-update). Configuration like the files
                         below it, so it is kept with them. Not while editing:
                         saving it rewrites the compose file under the editor -->
                    <div v-if="!isAdd && !isEditMode">
                        <h4 class="mb-3">{{ $t("autoUpdateStack") }}</h4>
                        <div class="shadow-box big-padding mb-3">
                            <select
                                v-model="autoUpdatePolicy"
                                class="form-select"
                                :aria-label="$t('autoUpdateStack')"
                                :disabled="processing"
                            >
                                <option :value="null">{{ $t("autoUpdateInherit") }}</option>
                                <option :value="true">{{ $t("autoUpdateAlways") }}</option>
                                <option :value="false">{{ $t("autoUpdateNever") }}</option>
                            </select>
                            <!-- One element per hint: Vue drops the whitespace
                                 between sibling templates, running them together -->
                            <div v-if="autoUpdateStatus && autoUpdatePolicy === null" class="form-text">
                                {{ $t("autoUpdateInheritHint", { behaviour: inheritedAutoUpdateLabel }) }}
                            </div>
                            <div v-if="autoUpdateStatus && !autoUpdateStatus.enabled" class="form-text">
                                {{ $t("autoUpdateDisabledHint") }}
                            </div>
                        </div>
                    </div>

                    <h4 class="mb-3">{{ stack.composeFileName }}</h4>

                    <!-- YAML editor -->
                    <div class="shadow-box mb-3 editor-box" :class="{'edit-mode' : isEditMode}">
                        <button v-if="isEditMode" v-b-modal.compose-editor-modal class="expand-button yaml-expand-button">
                            <font-awesome-icon icon="expand" />
                        </button>
                        <prism-editor
                            ref="editor"
                            v-model="stack.composeYAML"
                            class="yaml-editor"
                            :highlight="highlighterYAML"
                            line-numbers :readonly="!isEditMode"
                            @input="yamlCodeChange"
                            @focus="editorFocus = true"
                            @blur="editorFocus = false"
                        ></prism-editor>
                    </div>
                    <div v-if="isEditMode" class="mb-3">
                        {{ yamlError }}
                    </div>

                    <!-- YAML modal fullscreen editor -->
                    <BModal id="compose-editor-modal" :title="stack.composeFileName" scrollable size="xl" no-footer>
                        <div class="shadow-box mb-3 editor-box" :class="{'edit-mode' : isEditMode}">
                            <prism-editor
                                ref="editor"
                                v-model="stack.composeYAML"
                                class="yaml-editor"
                                :highlight="highlighterYAML"
                                line-numbers :readonly="!isEditMode"
                                @input="yamlCodeChange"
                                @focus="editorFocus = true"
                                @blur="editorFocus = false"
                            ></prism-editor>
                        </div>
                        <div v-if="isEditMode" class="mb-3">
                            {{ yamlError }}
                        </div>
                    </BModal>

                    <!-- Compose override editor -->
                    <div v-if="isEditMode && supportsComposeOverride" class="mb-3">
                        <h4 class="mb-3">{{ stack.composeOverrideFileName }}</h4>
                        <div class="shadow-box mb-1 editor-box" :class="{'edit-mode' : isEditMode}">
                            <prism-editor
                                v-model="stack.composeOverrideYAML"
                                class="yaml-editor"
                                :highlight="highlighterYAML"
                                line-numbers
                                @focus="editorFocus = true"
                                @blur="editorFocus = false"
                            ></prism-editor>
                        </div>
                        <div class="form-text">{{ $t("composeOverrideHint") }}</div>
                    </div>

                    <!-- ENV editor, read-only outside edit mode so the values can
                         be checked without having to start editing the stack.
                         The editor still handles Tab when readonly, indenting the
                         text and keeping the focus, so it lets go of Tab there -->
                    <div v-if="isEditMode || hasComposeENV">
                        <div class="d-flex align-items-center mb-3">
                            <h4 class="mb-0">.env</h4>
                            <button v-if="isEditMode" class="btn btn-outline-secondary btn-sm ms-2" :title="$t('generatePassword')" @click="showPasswordDialog = true">
                                <font-awesome-icon icon="key" class="me-1" />
                                {{ $t("generatePassword") }}
                            </button>
                        </div>
                        <div class="shadow-box mb-3 editor-box" :class="{'edit-mode' : isEditMode}">
                            <prism-editor
                                ref="editor"
                                v-model="stack.composeENV"
                                class="env-editor"
                                :highlight="highlighterENV"
                                line-numbers :readonly="!isEditMode"
                                :ignore-tab-key="!isEditMode"
                                @focus="editorFocus = true"
                                @blur="editorFocus = false"
                            ></prism-editor>
                        </div>
                    </div>

                    <div v-if="isEditMode">
                        <!-- Volumes -->
                        <div v-if="false">
                            <h4 class="mb-3">{{ $t("volume", 2) }}</h4>
                            <div class="shadow-box big-padding mb-3">
                            </div>
                        </div>

                        <!-- Networks -->
                        <h4 class="mb-3">{{ $t("network", 2) }}</h4>
                        <div class="shadow-box big-padding mb-3">
                            <NetworkInput />
                        </div>
                    </div>

                    <!-- <div class="shadow-box big-padding mb-3">
                        <div class="mb-3">
                            <label for="name" class="form-label"> Search Templates</label>
                            <input id="name" v-model="name" type="text" class="form-control" placeholder="Search..." required>
                        </div>

                        <prism-editor v-if="false" v-model="yamlConfig" class="yaml-editor" :highlight="highlighter" line-numbers @input="yamlCodeChange"></prism-editor>
                    </div>-->
                </div>
            </div>

            <div v-if="!stack.isManagedByDockge && !processing">
                {{ $t("stackNotManagedByDockgeMsg") }}
            </div>

            <!-- Delete Dialog -->
            <BModal v-model="showDeleteDialog" :cancelTitle="$t('cancel')" :okTitle="$t('deleteStack')" okVariant="danger" @ok="deleteDialog">
                {{ $t("deleteStackMsg") }}
            </BModal>

            <!-- Generate Password Dialog -->
            <BModal v-model="showPasswordDialog" :title="$t('generatePassword')" :close-on-esc="true">
                <BForm @submit.prevent="generateAndCopyPassword">
                    <div class="mb-3">
                        <label class="form-label">{{ $t("passwordFormat") }}</label>
                        <select v-model="passwordOptions.format" class="form-select">
                            <option value="base64">{{ $t("passwordFormatBase64") }}</option>
                            <option value="hex">{{ $t("passwordFormatHex") }}</option>
                            <option value="alphanumeric">{{ $t("passwordFormatAlphanumeric") }}</option>
                        </select>
                    </div>

                    <div class="mb-3">
                        <label class="form-label">
                            {{ passwordOptions.format === "alphanumeric" ? $t("passwordLengthChars") : $t("passwordLengthBytes") }}
                        </label>
                        <input
                            v-model.number="passwordOptions.length"
                            type="number"
                            min="1"
                            max="256"
                            class="form-control"
                        />
                    </div>

                    <!-- Character sets only apply to the custom alphanumeric format -->
                    <template v-if="passwordOptions.format === 'alphanumeric'">
                        <BFormCheckbox v-model="passwordOptions.uppercase" switch>{{ $t("passwordUppercase") }}</BFormCheckbox>
                        <BFormCheckbox v-model="passwordOptions.lowercase" switch>{{ $t("passwordLowercase") }}</BFormCheckbox>
                        <BFormCheckbox v-model="passwordOptions.numbers" switch>{{ $t("passwordNumbers") }}</BFormCheckbox>
                        <BFormCheckbox v-model="passwordOptions.symbols" switch>{{ $t("passwordSymbols") }}</BFormCheckbox>
                        <p v-if="!passwordCharsetSelected" class="text-danger mt-2 mb-0">
                            {{ $t("passwordNoCharsetSelected") }}
                        </p>
                    </template>

                    <!-- Show the equivalent openssl command that most compose projects reference -->
                    <p v-if="opensslCommandHint" class="text-muted small mt-3 mb-0">
                        {{ $t("passwordEquivalentCommand") }} <code>{{ opensslCommandHint }}</code>
                    </p>
                </BForm>

                <template #footer>
                    <button class="btn btn-primary" :disabled="!passwordFormatValid || !passwordLengthValid" @click="generateAndCopyPassword">
                        <font-awesome-icon icon="key" class="me-1" />{{ $t("generateAndCopyPassword") }}
                    </button>
                </template>
            </BModal>
        </div>
    </transition>
</template>

<script lang="ts">
import { defineComponent } from "vue";
import { highlight, hooks, languages } from "prismjs/components/prism-core";
import { PrismEditor } from "vue-prism-editor";
import "prismjs/components/prism-yaml";

import "prismjs/themes/prism-tomorrow.css";
import "vue-prism-editor/dist/prismeditor.min.css";
import { FontAwesomeIcon } from "@fortawesome/vue-fontawesome";
import { parse as parseYAML } from "yaml";
import {
    COMBINED_TERMINAL_COLS,
    COMBINED_TERMINAL_ROWS,
    DEFAULT_COMPOSE_OVERRIDE_FILE_NAME,
    getCombinedTerminalName,
    getComposeTerminalName,
    UNKNOWN
} from "../../../common/util-common";
import { StackData } from "../../../common/types";
import { ComposeDocument } from "../../../common/compose-document";
import { definedVariableNames, isUnresolvedVariable } from "../../../common/compose-variables";
import { BModal } from "bootstrap-vue-next";
import NetworkInput from "../components/NetworkInput.vue";
import ProgressTerminal from "../components/ProgressTerminal.vue";

const template = `
services:
  nginx:
    image: nginx:latest
    restart: unless-stopped
    ports:
      - "8080:80"
`;

const envDefault = "# VARIABLE=value #comment";

type PasswordFormat = "base64" | "hex" | "alphanumeric";

interface PasswordOptions {
    format?: PasswordFormat;
    length?: number;
    uppercase?: boolean;
    lowercase?: boolean;
    numbers?: boolean;
    symbols?: boolean;
}

let yamlErrorTimeout: ReturnType<typeof setTimeout> | undefined = undefined;
let updateStackDataTimeout: ReturnType<typeof setTimeout> | undefined = undefined;
let updateServiceStatsTimeout: ReturnType<typeof setTimeout> | undefined = undefined;

let prismjsSymbolDefinition = {
    "symbol": {
        pattern: /(?<!\$)\$(\{[^{}]*\}|\w+)/,
    }
};

/**
 * The variable names the .env of the stack being highlighted defines.
 *
 * At module level because Prism's wrap hook is global and is handed no context
 * of its own; set from highlighterYAML() just before each pass.
 */
let definedEnvNames = new Set<string>();

let symbolHookAdded = false;

/**
 * Tooltip for a flagged variable. Held here rather than looked up in the hook,
 * which runs per token and has no component to translate against.
 */
let undefinedVariableTitle = "";

/**
 * Mark the interpolations that would be substituted with nothing, so a typo in
 * a variable name is visible rather than silently blanking an image tag or a
 * port. Registered once: Prism keeps its hooks for the life of the page.
 */
function addUndefinedVariableHook() {
    if (symbolHookAdded) {
        return;
    }
    symbolHookAdded = true;

    hooks.add("wrap", (env : {
        type : string,
        content : string,
        classes : string[],
        attributes : Record<string, string>,
    }) => {
        if (env.type === "symbol" && isUnresolvedVariable(env.content, definedEnvNames)) {
            env.classes.push("symbol-undefined");
            env.attributes.title = undefinedVariableTitle;
        }
    });
}

export default defineComponent({
    components: {
        NetworkInput,
        FontAwesomeIcon,
        PrismEditor,
        ProgressTerminal,
        BModal,
    },

    beforeRouteUpdate(to, from, next) {
        this.exitConfirm(next);
    },

    beforeRouteLeave(to, from, next) {
        this.exitConfirm(next);
    },

    data() {
        return {
            editorFocus: false,
            composeDocument: new ComposeDocument(),
            yamlError: "",
            processing: false,
            // Translation key of the operation currently running on the stack,
            // shown next to the terminal while it runs
            runningAction: "",
            combinedTerminalRows: COMBINED_TERMINAL_ROWS,
            combinedTerminalCols: COMBINED_TERMINAL_COLS,
            stack: {},
            serviceStats: undefined,
            isEditMode: false,
            showDeleteDialog: false,
            checkingImageUpdates: false,
            newContainerName: "",
            stopUpdateTimeouts: false,
            showUpdateDialog: false,
            updateDialogData: {
                pruneAfterUpdate: false,
                pruneAllAfterUpdate: false
            },
            showTagInput: false,
            newTag: "",
            // Global auto update settings, used to explain what "Inherit" resolves to
            autoUpdateStatus: null,
            showPasswordDialog: false,
            passwordOptions: {
                format: "base64",
                length: 32,
                uppercase: true,
                lowercase: true,
                numbers: true,
                symbols: false
            }
        };
    },

    computed: {
        /**
         * The services to render, keyed by name.
         *
         * A compose file that pulls its services in with `include:` declares
         * none of them itself, so nothing was shown for such a stack at all.
         * Anything docker reports for this stack is therefore shown alongside
         * what the file declares.
         *
         * Not in edit mode: the editor writes the file back out, and a service
         * the file does not own has no business being added to it.
         * @returns {object} Services keyed by name
         */
        /**
         * The stack's free-text notes, read from and written to x-dockge.notes.
         * @returns {string} The notes, or "" when the stack has none
         */
        notes: {
            get(): string {
                return this.composeDocument.xDockge.notes;
            },
            set(value: string) {
                // The deep watcher on composeDocument writes the YAML back out,
                // the same way the URL list above does
                this.composeDocument.xDockge.notes = value;
            },
        },

        /**
         * Whether this stack's agent sends the compose override file.
         *
         * An agent from before this existed simply leaves the field out, which
         * is how the editor knows not to offer something the other end cannot
         * save. A new stack gets the editor too; whether its agent can take
         * the file is found out once the stack has been saved, see
         * withComposeOverrideSaved().
         * @returns {boolean} true when the override editor should be shown
         */
        supportsComposeOverride() {
            return typeof this.stack.composeOverrideFileName === "string";
        },

        /**
         * Whether the stack has a .env worth showing outside edit mode. A blank
         * one is the same as none: the backend does not even pass it to docker.
         * @returns {boolean} true when the .env has anything in it
         */
        hasComposeENV(): boolean {
            return (this.stack.composeENV ?? "").trim() !== "";
        },

        displayedServices() {
            const declared = this.composeDocument.services.getServices();

            if (this.isEditMode) {
                return declared;
            }

            const shown = { ...declared };

            for (const name of Object.keys(this.stack.services ?? {})) {
                if (!(name in shown)) {
                    shown[name] = this.composeDocument.services.getService(name);
                }
            }

            return shown;
        },

        passwordCharsetSelected(): boolean {
            const o = this.passwordOptions;
            return o.uppercase || o.lowercase || o.numbers || o.symbols;
        },

        passwordFormatValid(): boolean {
            // Character-set selection only matters for the custom alphanumeric format.
            if (this.passwordOptions.format === "alphanumeric") {
                return this.passwordCharsetSelected;
            }
            return true;
        },

        passwordLengthValid(): boolean {
            const length = this.passwordOptions.length;
            return Number.isInteger(length) && length >= 1 && length <= 256;
        },

        opensslCommandHint(): string {
            const { format, length } = this.passwordOptions;
            if (!this.passwordLengthValid) {
                return "";
            }
            if (format === "base64") {
                return `openssl rand -base64 ${length}`;
            }
            if (format === "hex") {
                return `openssl rand -hex ${length}`;
            }
            return "";
        },

        agentName(): string {
            return this.$root.getAgentName(this.endpoint);
        },

        fullWidthLog(): boolean {
            return this.$root.fullWidthLog;
        },

        agentCount(): number {
            return this.$root.agentCount;
        },

        agentList() {
            return this.$root.agentList;
        },

        agentStatusList() {
            return this.$root.agentStatusList;
        },

        urls(this: {composeDocument: ComposeDocument}): {display: string, url: string}[] {
            let urls: {display: string, url: string}[] = [];
            for (const url of this.composeDocument.xDockge.urls.values) {
                let display;
                try {
                    let obj = new URL(url);
                    let pathname = obj.pathname;
                    if (pathname === "/") {
                        pathname = "";
                    }
                    display = obj.host + pathname + obj.search;
                } catch (e) {
                    display = url;
                }

                urls.push({
                    display,
                    url,
                });
            }
            return urls;
        },

        isAdd(): boolean {
            return this.$route.path === "/compose";
        },

        /**
         * The stack's auto update preference: true, false, or null to follow the
         * global default. Setting it writes x-dockge.auto-update to the compose file.
         */
        autoUpdatePolicy: {
            get(): boolean | null {
                return this.stack.autoUpdate ?? null;
            },
            set(policy: boolean | null) {
                this.saveAutoUpdate(policy);
            },
        },

        /** What stacks without a preference of their own currently do */
        inheritedAutoUpdateLabel(): string {
            const behaviour = this.autoUpdateStatus?.defaultBehaviour;
            return behaviour === "update" ? this.$t("autoUpdateDefaultUpdate") : this.$t("autoUpdateDefaultNone");
        },

        terminalName(): string {
            if (!this.stack.name) {
                return "";
            }
            return getComposeTerminalName(this.endpoint, this.stack.name);
        },

        progressTerminal(): typeof ProgressTerminal {
            return this.$refs.progressTerminal as typeof ProgressTerminal;
        },

        combinedTerminalName(): string {
            if (!this.stack.name) {
                return "";
            }
            return getCombinedTerminalName(this.endpoint, this.stack.name);
        },

        endpoint(): string {
            return this.stack.endpoint || this.$route.params.endpoint || "";
        },

        url(): string {
            if (this.stack.endpoint) {
                return `/compose/${this.stack.name}/${this.stack.endpoint}`;
            } else {
                return `/compose/${this.stack.name}`;
            }
        },

        hasExitedServices(this: {stack: StackData}): boolean {
            return Object.values(this.stack.services).some(service => service.state === "exited");
        },

        hasRunningServices(this: {stack: StackData}): boolean {
            return Object.values(this.stack.services).some(service => service.state === "running");
        },

        hasInactiveServices(this: { composeDocument: ComposeDocument, stack: StackData }): boolean {
            for (const service of this.composeDocument.services.names) {
                if (!this.stack.services[service]) {
                    return true;
                }
            }

            return false;
        }
    },

    watch: {
        "stack.composeYAML": {
            handler() {
                if (this.editorFocus) {
                    console.debug("yaml code changed");
                    this.yamlCodeChange();
                }
            },
            deep: true,
        },

        "stack.composeENV": {
            handler() {
                if (this.editorFocus) {
                    console.debug("env code changed");
                    this.yamlCodeChange();
                }
            },
            deep: true,
        },

        composeDocument: {
            handler() {
                if (!this.editorFocus) {
                    console.debug("composeDocument changed");
                    this.stack.composeYAML = this.composeDocument.toYAML();
                }
            },
            deep: true,
        },

        $route(to, from) {

        },

        // A dropped connection means the callback that would have ended the
        // running operation is never coming, so the buttons and the message
        // saying what is running have to be released here instead
        "$root.socketIO.connected"(connected: boolean) {
            if (!connected && this.processing) {
                this.stopComposeAction();
            }
        }
    },

    mounted() {
        if (this.isAdd) {
            this.processing = false;
            this.isEditMode = true;

            let composeYAML: string;
            let composeENV: string;

            // Set when arriving from the "convert docker run" dialog, which has
            // already produced the compose file this stack should start from
            const fromConverter = !!this.$root.composeTemplate;

            if (fromConverter) {
                composeYAML = this.$root.composeTemplate;
                this.$root.composeTemplate = "";
            } else {
                composeYAML = template;
            }
            if (this.$root.envTemplate) {
                composeENV = this.$root.envTemplate;
                this.$root.envTemplate = "";
            } else {
                composeENV = envDefault;
            }

            this.stack = {
                name: "",
                status: UNKNOWN,
                started: false,
                imageUpdatesAvailable: false,
                tags: [],
                autoUpdate: null,
                composeYAML: composeYAML,
                composeENV: composeENV,
                composeOverrideFileName: DEFAULT_COMPOSE_OVERRIDE_FILE_NAME,
                composeOverrideYAML: "",
                isManagedByDockge: true,
                composeFileName: "",
                endpoint: "",
                primaryHostname: "",
                services: {}
            };
            this.yamlCodeChange();

            if (!fromConverter) {
                this.applyDefaultComposeTemplate();
            }
        } else {
            this.stack.name = this.$route.params.stackName;
            this.loadStack();
            this.loadAutoUpdateStatus();
        }

        this.updateStackData();
        this.startUpdateServiceStatsTimeout();
    },

    unmounted() {

    },

    methods: {
        resetUpdateDialog() {
            this.updateDialogData = {
                pruneAfterUpdate: false,
                pruneAllAfterUpdate: false
            };
        },

        addTag() {
            if (this.newTag.trim() === "") {
                return;
            }

            if (!this.stack.tags) {
                this.stack.tags = [];
            }

            // Check if tag already exists
            if (this.stack.tags.includes(this.newTag.trim())) {
                alert("Tag already exists");
                return;
            }

            this.stack.tags.push(this.newTag.trim());
            this.newTag = "";
            this.saveTags();
        },

        removeTag(index) {
            this.stack.tags.splice(index, 1);
            this.saveTags();
        },

        /**
         * Persist the auto update preference into the stack's compose file.
         * @param policy true, false, or null to follow the global default
         */
        saveAutoUpdate(policy: boolean | null) {
            const previous = this.stack.autoUpdate ?? null;
            // Show the new selection right away, revert below if the server rejects it
            this.stack.autoUpdate = policy;

            this.$root.emitAgent(this.endpoint, "setStackAutoUpdate", this.stack.name, policy, (res) => {
                if (res.ok) {
                    this.$root.toastSuccess(res.msg);
                    // The compose file changed on disk, pull the new YAML into the editor
                    this.updateStackData();
                    this.$root.emitAgent(this.endpoint, "requestStackList");
                } else {
                    this.stack.autoUpdate = previous;
                    this.$root.toastError(res.msg);
                }
            });
        },

        /** Load the global auto update settings, to explain what "Inherit" means here */
        loadAutoUpdateStatus() {
            this.$root.getSocket().emit("getAutoUpdateStatus", (res) => {
                if (res.ok) {
                    this.autoUpdateStatus = res;
                }
            });
        },

        saveTags() {
            this.$root.emitAgent(this.endpoint, "updateStackTags", this.stack.name, this.stack.tags, (res) => {
                if (res.ok) {
                    this.$root.toastSuccess(res.msg);
                    // Refresh stack list to update the UI
                    this.$root.emitAgent(this.endpoint, "requestStackList");
                } else {
                    this.$root.toastError(res.msg);
                }
            });
        },

        startUpdateStackDataTimeout() {
            clearTimeout(updateStackDataTimeout);
            updateStackDataTimeout = setTimeout(async () => {
                this.updateStackData();
            }, 5000);
        },

        updateStackData() {
            if (!this.isAdd && !this.isEditMode) {
                this.$root.emitAgent(this.endpoint, "updateStackData", this.stack.name, (res) => {
                    if (res.ok) {
                        this.stack = res.stack;
                    }
                });
            }

            if (!this.stopUpdateTimeouts) {
                this.startUpdateStackDataTimeout();
            }
        },

        startUpdateServiceStatsTimeout() {
            clearTimeout(updateServiceStatsTimeout);
            updateServiceStatsTimeout = setTimeout(async () => {
                this.updateServiceStats();
            }, 2000);
        },

        updateServiceStats() {
            if (!this.isAdd && !this.isEditMode) {
                this.$root.emitAgent(this.endpoint, "updateServiceStats", this.stack.name, (res) => {
                    if (res.ok) {
                        this.serviceStats = res.serviceStats;
                    }
                });
            }

            if (!this.stopUpdateTimeouts) {
                this.startUpdateServiceStatsTimeout();
            }
        },

        getServiceData(serviceName) {
            return this.stack.services[serviceName];
        },

        getServiceStats(serviceName) {
            return this.serviceStats?.[this.getServiceData(serviceName)?.containerName];
        },

        exitConfirm(next) {
            if (this.isEditMode) {
                if (confirm(this.$t("confirmLeaveStack"))) {
                    this.exitAction();
                    next();
                } else {
                    next(false);
                }
            } else {
                this.exitAction();
                next();
            }
        },

        exitAction() {
            console.log("exitAction");
            this.stopUpdateTimeouts = true;
            clearTimeout(updateStackDataTimeout);
        },

        /**
         * @param {string} translationKey Message naming the operation, shown
         * next to the terminal until it finishes. An operation runs as several
         * docker commands in a row, and the quiet moments between them are
         * otherwise indistinguishable from nothing happening at all.
         */
        startComposeAction(translationKey = "") {
            this.runningAction = translationKey;
            this.processing = true;
            this.progressTerminal.show();
        },

        stopComposeAction() {
            this.runningAction = "";
            this.processing = false;
            this.progressTerminal.hideWithTimeout();
        },

        loadStack() {
            this.$root.emitAgent(this.endpoint, "getStack", this.stack.name, (res) => {
                if (res.ok) {
                    this.stack = res.stack;
                    this.yamlCodeChange();
                    this.processing = false;
                } else {
                    this.$root.toastRes(res);
                }
            });
        },

        /**
         * The arguments that end a save or deploy: the revision this page
         * loaded, then the callback. Older agents send no revision
         * and read their callback from that position, so they get none.
         * @param {boolean} isAdd Whether the stack is being created
         * @param {Function} callback The answer
         * @returns {Array} The trailing arguments
         */
        saveArgs(isAdd, callback) {
            if (!isAdd && typeof this.stack.revision === "string") {
                return [ this.stack.revision, callback ];
            }
            return [ callback ];
        },

        deployStack() {
            // A second press, or Enter, before the first has answered
            if (this.processing) {
                return;
            }

            if (this.composeDocument.services.isEmpty()) {
                this.$root.toastError("No services found in compose.yaml");
                return;
            }

            let serviceNames = this.composeDocument.services.names;

            // Set the stack name if empty, use the first container name
            if (!this.stack.name && serviceNames.length > 0) {
                const serviceName = serviceNames[0];
                const service = this.composeDocument.services.getService(serviceName);

                this.stack.name = service.get("container_name", serviceName);
            }

            this.startComposeAction("stackDeploying");

            // Ahead of the deploy: docker compose merges the override file as it
            // brings the stack up, so it has to be on disk by then
            this.withComposeOverrideSaved((isAdd) => {
                this.$root.emitAgent(this.stack.endpoint, "deployStack", this.stack.name, this.stack.composeYAML, this.stack.composeENV, isAdd, ...this.saveArgs(isAdd, (res) => {
                    this.stopComposeAction();
                    this.$root.toastRes(res);

                    // Sent back whenever the files were written, also when
                    // docker then failed, so the next try is not refused
                    if (typeof res.revision === "string") {
                        this.stack.revision = res.revision;
                    }

                    if (res.ok) {
                        this.isEditMode = false;
                        this.$router.push(this.url);
                    }
                }));
            }, () => this.stopComposeAction());
        },

        saveStack() {
            if (this.processing) {
                return;
            }
            this.processing = true;

            this.withComposeOverrideSaved((isAdd) => {
                this.$root.emitAgent(this.stack.endpoint, "saveStack", this.stack.name, this.stack.composeYAML, this.stack.composeENV, isAdd, ...this.saveArgs(isAdd, (res) => {
                    this.processing = false;
                    this.$root.toastRes(res);

                    if (res.ok) {
                        if (typeof res.revision === "string") {
                            this.stack.revision = res.revision;
                        }
                        this.isEditMode = false;
                        this.$router.push(this.url);
                    }
                }));
            }, () => {
                this.processing = false;
            });
        },

        /**
         * Write the compose override file, then carry on with saving or
         * deploying the stack itself.
         *
         * Its own event rather than another argument to saveStack, whose
         * callback is positional and so could not take one without breaking
         * agents that have not been upgraded.
         *
         * A new stack has no folder to write the file into yet, so when it
         * has an override the stack is saved first, and the save or deploy
         * that follows is of a stack that now exists.
         * @param {Function} next Called once the override is stored, with
         * whether the stack still has to be created
         * @param {Function} onError Called instead when it could not be
         * @returns {void}
         */
        withComposeOverrideSaved(next, onError) {
            if (!this.supportsComposeOverride) {
                next(this.isAdd);
                return;
            }

            const override = this.stack.composeOverrideYAML ?? "";

            if (this.isAdd) {
                if (!override.trim()) {
                    next(true);
                    return;
                }
                this.createWithOverride(override, () => next(false), onError);
                return;
            }

            this.$root.emitAgent(this.stack.endpoint, "saveStackOverride", this.stack.name, override, ...this.saveArgs(false, (res) => {
                if (!res.ok) {
                    this.$root.toastRes(res);
                    onError();
                    return;
                }

                // Writing the override moved the revision; the save that
                // follows is checked against the new one
                if (typeof res.revision === "string") {
                    this.stack.revision = res.revision;
                }

                next(false);
            }));
        },

        /**
         * Save a new stack, then write its override file next to it.
         *
         * Agents from before compose override files existed have no event to
         * write one with, and would never answer it. The stack as they send
         * it back leaves out its override file's name, so that is asked first,
         * and such an agent gets the stack without the override.
         * @param {string} override The override file's contents
         * @param {Function} next Called once both are stored
         * @param {Function} onError Called instead when either could not be
         * @returns {void}
         */
        createWithOverride(override, next, onError) {
            // Checked before anything is written, so a typo does not leave a
            // half-created stack behind
            try {
                parseYAML(override);
            } catch (e) {
                this.$root.toastError(`${this.stack.composeOverrideFileName}: ${e.message}`);
                onError();
                return;
            }

            const endpoint = this.stack.endpoint;
            const name = this.stack.name;

            this.$root.emitAgent(endpoint, "saveStack", name, this.stack.composeYAML, this.stack.composeENV, true, (saved) => {
                if (!saved.ok) {
                    this.$root.toastRes(saved);
                    onError();
                    return;
                }

                this.$root.emitAgent(endpoint, "getStack", name, (res) => {
                    if (!res.ok || typeof res.stack?.composeOverrideFileName !== "string") {
                        if (res.ok) {
                            this.$root.toastError(this.$t("composeOverrideUnsupported"));
                        }
                        next();
                        return;
                    }

                    this.$root.emitAgent(endpoint, "saveStackOverride", name, override, (written) => {
                        if (!written.ok) {
                            this.$root.toastRes(written);
                            onError();
                            return;
                        }
                        next();
                    });
                });
            });
        },

        startStack() {
            this.startComposeAction("stackStarting");

            this.$root.emitAgent(this.endpoint, "startStack", this.stack.name, (res) => {
                this.stopComposeAction();
                this.$root.toastRes(res);
            });
        },

        stopStack() {
            this.startComposeAction("stackStopping");

            this.$root.emitAgent(this.endpoint, "stopStack", this.stack.name, (res) => {
                this.stopComposeAction();
                this.$root.toastRes(res);
            });
        },

        downStack() {
            this.startComposeAction("stackDowning");

            this.$root.emitAgent(this.endpoint, "downStack", this.stack.name, (res) => {
                this.stopComposeAction();
                this.$root.toastRes(res);
            });
        },

        restartStack() {
            this.startComposeAction("stackRestarting");

            this.$root.emitAgent(this.endpoint, "restartStack", this.stack.name, (res) => {
                this.stopComposeAction();
                this.$root.toastRes(res);
            });
        },

        checkImageUpdates() {
            this.checkingImageUpdates = true;
            this.$root.emitAgent(this.endpoint, "checkStackImageUpdates", this.stack.name, (res) => {
                this.checkingImageUpdates = false;
                if (res.ok && res.stack) {
                    this.stack = res.stack;
                }
                this.$root.toastRes(res);
            });
        },

        updateStack() {
            this.showUpdateDialog = false;
            this.startComposeAction("stackUpdating");

            this.$root.emitAgent(this.endpoint, "updateStack", this.stack.name, this.updateDialogData.pruneAfterUpdate, this.updateDialogData.pruneAllAfterUpdate, (res) => {
                this.stopComposeAction();
                this.$root.toastRes(res);
            });
        },

        deleteDialog() {
            this.$root.emitAgent(this.endpoint, "deleteStack", this.stack.name, (res) => {
                this.$root.toastRes(res);
                if (res.ok) {
                    this.$router.push("/");
                }
            });
        },

        discardStack() {
            this.loadStack();
            this.isEditMode = false;
        },

        highlighterYAML(code) {
            if (!languages.yaml_with_symbols) {
                languages.yaml_with_symbols = languages.insertBefore("yaml", "punctuation", {
                    "symbol": prismjsSymbolDefinition["symbol"]
                });
            }

            addUndefinedVariableHook();
            definedEnvNames = definedVariableNames(this.stack.composeENV ?? "");
            undefinedVariableTitle = this.$t("undefinedVariable");

            return highlight(code, languages.yaml_with_symbols);
        },

        highlighterENV(code) {
            if (!languages.docker_env) {
                languages.docker_env = {
                    "comment": {
                        pattern: /(^#| #).*$/m,
                        greedy: true
                    },
                    "keyword": {
                        pattern: /^\w*(?=[:=])/m,
                        greedy: true
                    },
                    "value": {
                        pattern: /(?<=[:=]).*?((?= #)|$)/m,
                        greedy: true,
                        inside: {
                            "string": [
                                {
                                    pattern: /^ *'.*?(?<!\\)'/m,
                                },
                                {
                                    pattern: /^ *".*?(?<!\\)"|^.*$/m,
                                    inside: prismjsSymbolDefinition
                                },
                            ],
                        },
                    },
                };
            }
            return highlight(code, languages.docker_env);
        },

        /**
         * Start a new stack from the template configured in Settings, when there
         * is one.
         *
         * Fetched here rather than kept on $root: it is only ever wanted on the
         * way to a new stack, so there is no reason for every page to carry it.
         * @returns {void}
         */
        applyDefaultComposeTemplate() {
            this.$root.getSocket().emit("getSettings", (res) => {
                if (!res?.ok || !this.isAdd) {
                    return;
                }

                const configuredOverride = res.data?.defaultComposeOverrideTemplate;
                if (configuredOverride && !this.stack.composeOverrideYAML) {
                    this.stack.composeOverrideYAML = configuredOverride;
                }

                const configured = res.data?.defaultComposeTemplate;
                if (!configured) {
                    return;
                }

                // Only while the editor still holds the built-in example: the
                // settings arrive after the page does, and overwriting something
                // the user has already typed would lose it
                if (this.stack.composeYAML === template) {
                    this.stack.composeYAML = configured;
                    this.yamlCodeChange();
                }
            });
        },

        yamlCodeChange() {
            try {
                this.composeDocument = new ComposeDocument(this.stack.composeYAML, this.stack.composeENV);

                clearTimeout(yamlErrorTimeout);
                this.yamlError = "";
            } catch (e) {
                console.log("ymlError", e);

                clearTimeout(yamlErrorTimeout);

                if (this.yamlError) {
                    this.yamlError = e.message;

                } else {
                    yamlErrorTimeout = setTimeout(() => {
                        this.yamlError = e.message;
                    }, 3000);
                }
            }
        },

        enableEditMode() {
            this.isEditMode = true;
        },

        checkYAML() {

        },

        addContainer() {
            this.checkYAML();

            if (this.composeDocument.services.has(this.newContainerName)) {
                this.$root.toastError("Container name already exists");
                return;
            }

            if (!this.newContainerName) {
                this.$root.toastError("Container name cannot be empty");
                return;
            }

            this.composeDocument.services.set(
                this.newContainerName,
                { restart: "unless-stopped" }
            );

            this.newContainerName = "";
            let element = this.$refs.containerList.lastElementChild;
            element.scrollIntoView({
                block: "start",
                behavior: "smooth"
            });
        },

        stackNameToLowercase() {
            this.stack.name = this.stack?.name?.toLowerCase();
        },

        generatePassword(options: PasswordOptions = {}) {
            const {
                format = "base64",
                length = 32,
                uppercase = true,
                lowercase = true,
                numbers = true,
                symbols = false,
            } = options;

            // Byte-encoded formats mirror `openssl rand -base64 N` / `-hex N`,
            // where the length is the number of random bytes.
            if (format === "base64") {
                return this.randomBase64(length);
            }
            if (format === "hex") {
                return this.randomHex(length);
            }

            const charsets: string[] = [];
            if (uppercase) {
                charsets.push("ABCDEFGHIJKLMNOPQRSTUVWXYZ");
            }
            if (lowercase) {
                charsets.push("abcdefghijklmnopqrstuvwxyz");
            }
            if (numbers) {
                charsets.push("0123456789");
            }
            if (symbols) {
                charsets.push("!@#$%^&*()-_=+[]{};:,.<>?");
            }

            if (charsets.length === 0) {
                return "";
            }

            const chars = charsets.join("");

            // Ensure at least one character from each selected charset, then fill
            // the rest randomly, and finally shuffle so the guaranteed characters
            // are not always at the start.
            const passwordChars: string[] = [];
            for (const charset of charsets) {
                passwordChars.push(charset[this.randomInt(charset.length)]);
            }
            while (passwordChars.length < length) {
                passwordChars.push(chars[this.randomInt(chars.length)]);
            }
            // Truncate in case the number of charsets exceeds the requested length.
            passwordChars.length = length;

            // Fisher–Yates shuffle using cryptographically secure randomness.
            for (let i = passwordChars.length - 1; i > 0; i--) {
                const j = this.randomInt(i + 1);
                [ passwordChars[i], passwordChars[j] ] = [ passwordChars[j], passwordChars[i] ];
            }

            return passwordChars.join("");
        },

        randomInt(max: number) {
            // Rejection sampling to avoid modulo bias.
            const limit = Math.floor(0xFFFFFFFF / max) * max;
            const randomValues = new Uint32Array(1);
            let value: number;
            do {
                crypto.getRandomValues(randomValues);
                value = randomValues[0];
            } while (value >= limit);
            return value % max;
        },

        randomBytes(byteLength: number): Uint8Array {
            const bytes = new Uint8Array(byteLength);
            crypto.getRandomValues(bytes);
            return bytes;
        },

        randomBase64(byteLength: number): string {
            const bytes = this.randomBytes(byteLength);
            let binary = "";
            for (let i = 0; i < bytes.length; i++) {
                binary += String.fromCharCode(bytes[i]);
            }
            // btoa produces standard base64, matching `openssl rand -base64`.
            return btoa(binary);
        },

        randomHex(byteLength: number): string {
            const bytes = this.randomBytes(byteLength);
            return Array.from(bytes)
                .map((b) => b.toString(16).padStart(2, "0"))
                .join("");
        },

        async generateAndCopyPassword() {
            if (!this.passwordFormatValid || !this.passwordLengthValid) {
                return;
            }
            const password = this.generatePassword(this.passwordOptions);
            try {
                await navigator.clipboard.writeText(password);
                this.$root.toastSuccess(this.$t("passwordCopied"));
                this.showPasswordDialog = false;
            } catch (error) {
                console.error("Failed to copy password to clipboard:", error);
                this.$root.toastError(this.$t("passwordCopyFailed"));
            }
        },

    }
});
</script>

<style scoped lang="scss">
@import "../styles/vars.scss";

.terminal {
    height: 200px;
}

.editor-box {
    font-family: 'JetBrains Mono', monospace;
    font-size: 14px;
    &.edit-mode {
        background-color: #2c2f38 !important;
    }
    position: relative;
}

.expand-button {
    all: unset;
    cursor: pointer;
}

.expand-button svg {
    width:20px;
    height: 20px;
}

.expand-button:hover {
    color: white;
}

.yaml-expand-button {
    position: absolute;
    right: 15px;
    top: 15px;
    z-index: 10;
}

.stack-notes {
    padding: 12px 16px;
    // Notes are typed as plain text, so the line breaks the user put in are the
    // only structure they have
    white-space: pre-wrap;
    overflow-wrap: anywhere;
}

.agent-name {
    font-size: 13px;
    color: $dark-font-color3;
}

// Prism writes the editor's markup itself, so these spans are only reachable
// from here through :deep()
:deep(.token.symbol-undefined) {
    color: $warning;
    // Underlined as well as coloured: the editor's theme is already colourful,
    // and this has to read as a warning rather than as one more token type
    text-decoration: underline wavy;
    text-decoration-thickness: 1px;
    text-underline-offset: 3px;
}

:deep(.compose-dropdown-menu) {
    --bs-dropdown-bg: #{$dark-bg};
    --bs-dropdown-padding-x: 0.5rem;
}

:deep(.compose-dropdown-item-normal) {
    $bg-color: $dark-header-bg;
    $fg-color: $dark-font-color4;

    background-color: $bg-color;
    color: $fg-color;

    &:hover {
        background-color: lighten($bg-color, 8%);
        color: $fg-color;
    }
}

:deep(.compose-dropdown-item-danger) {
    $bg-color: $danger;
    $fg-color: white;

    background-color: $bg-color;
    color: $fg-color;

    &:hover {
        background-color: darken($bg-color, 8%);
        color: $fg-color;
    }
}

.tags-container {
    .tag-remove {
        cursor: pointer;
        font-size: 10px;
        opacity: 0.7;
        transition: opacity 0.1s ease-in-out;

        &:hover {
            opacity: 1;
        }
    }

    .badge {
        cursor: default;
    }
}

</style>
