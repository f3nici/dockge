<template>
    <div class="shadow-box" :class="{ 'has-filter': filterable }">
        <div v-if="filterable" class="terminal-filter">
            <font-awesome-icon icon="search" class="terminal-filter-icon" />
            <input
                v-model="filter"
                type="search"
                class="form-control form-control-sm"
                :placeholder="$t('filterLogPlaceholder')"
            />
            <span v-if="filter" class="terminal-filter-count">
                {{ $t("filterLogMatches", { count: matchingLineCount }) }}
            </span>
        </div>
        <div v-pre ref="terminal" class="main-terminal"></div>
    </div>
</template>

<script>
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { getConsoleTerminalName, TERMINAL_COLS, TERMINAL_ROWS } from "../../../common/util-common";
import { LogFilter } from "../../../common/log-filter";
import { getConsoleTabID } from "../util-frontend";

/**
 * Written when the shell exits: puts back what a program that did not get to
 * clean up may have left switched on, such as nano's alternate screen or mouse
 * reporting, which would otherwise turn mouse moves into keys
 */
const RESET_AFTER_EXIT = "\x1b[?1049l\x1b[?25h\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1004l";

export default {
    /**
     * @type {Terminal}
     */
    terminal: null,
    components: {

    },
    props: {
        // In mainTerminal mode, the console this tab gets is named for the tab
        // instead. This is the name used with an agent that predates that.
        name: {
            type: String,
            required: true,
        },

        endpoint: {
            type: String,
            required: true,
        },

        // Only set when mode is interactive
        stackName: {
            type: String,
            default: "",
        },

        // Only set when mode is interactive
        serviceName: {
            type: String,
            default: "",
        },

        // Require if mode is interactive
        shell: {
            type: String,
            default: "bash",
        },

        rows: {
            type: Number,
            default: TERMINAL_ROWS,
        },

        cols: {
            type: Number,
            default: TERMINAL_COLS,
        },

        // Mode
        // displayOnly: Only display terminal output
        // mainTerminal: The console, free input and output
        // interactive: A shell in a container, free input and output
        mode: {
            type: String,
            default: "displayOnly",
        },

        // Show a box that narrows the output down to the lines matching what is
        // typed into it. Only meaningful for logs, so it stays off by default.
        filterable: {
            type: Boolean,
            default: false,
        },
    },
    emits: [ "has-data" ],
    data() {
        return {
            first: true,
            // Width the terminal was last fitted to, so the container being
            // resized can be told from it merely being re-measured
            lastFitWidth: 0,
            filter: "",
            matchingLineCount: 0,
            // The console of this tab, in mainTerminal mode
            consoleName: this.mode === "mainTerminal" ? getConsoleTerminalName(this.endpoint, getConsoleTabID()) : "",
            // The shell has exited, and the next key starts a new one
            exited: false,
        };
    },
    computed: {
        /**
         * @returns {string} What the server knows this terminal as
         */
        terminalName() {
            return this.mode === "mainTerminal" ? this.consoleName : this.name;
        },

        /**
         * @returns {boolean} Whether this is a shell, which is typed into
         */
        acceptsInput() {
            return this.mode === "mainTerminal" || this.mode === "interactive";
        },

        /**
         * Goes up each time the connection to the endpoint is made again. The
         * server only knows the clients of a shell by the connection they had,
         * so after a new one this terminal has to attach again: until then
         * keys reached the shell, but nothing it wrote came back.
         *
         * @returns {number} The generation
         */
        connectionGeneration() {
            return this.$root.connectionGenerations[this.endpoint] ?? 0;
        },

        /**
         * Whether the browser is running on macOS, which pastes with Cmd rather
         * than Ctrl. userAgentData is the non-deprecated source but is still
         * Chromium-only, so navigator.platform stays as the fallback.
         *
         * @returns {boolean} true on macOS
         */
        isMac() {
            const platform = navigator.userAgentData?.platform || navigator.platform || "";
            return platform.toLowerCase().includes("mac");
        },
    },
    watch: {
        connectionGeneration() {
            if (this.acceptsInput) {
                this.reattach();
            }
        },

        filter(value) {
            this.terminal.reset();
            this.terminal.write(this.logFilter.setFilter(value));
            this.matchingLineCount = this.logFilter.matchingLineCount;
        },
    },
    created() {

    },
    mounted() {
        console.debug("Terminal " + this.name + " mounted");

        let cursorBlink = true;

        if (this.mode === "displayOnly") {
            cursorBlink = false;
        }

        // Not in data(): it holds the whole log and has no business being
        // reactive
        this.logFilter = new LogFilter();

        this.terminal = new Terminal({
            fontSize: 14,
            fontFamily: "'JetBrains Mono', monospace",
            cursorBlink,
            cols: this.cols,
            rows: this.rows,
        });

        if (this.acceptsInput) {
            this.interactiveTerminalConfig();
        }

        // Ctrl+C copies the selection instead of sending SIGINT, like most
        // terminal emulators. Without a selection it is passed through as usual.
        this.terminal.attachCustomKeyEventHandler(this.handleCustomKeyEvent);

        //this.terminal.loadAddon(new WebLinksAddon());

        // Bind to a div
        this.terminal.open(this.$refs.terminal);

        if (this.mode !== "displayOnly") {
            this.terminal.focus();
        }

        // Add right-click context menu handler for paste
        this.$refs.terminal.addEventListener("contextmenu", this.handleContextMenu);

        // Add selection handler for copy to clipboard
        this.terminal.onSelectionChange(() => {
            this.handleSelection();
        });

        // Notify parent component when data is received
        this.terminal.onCursorMove(() => {
            console.debug("onData triggered");
            if (this.first) {
                this.$emit("has-data");
                this.first = false;
            }
        });

        this.bind();

        if (this.acceptsInput) {
            this.attach();
        }

        // Fit the terminal width to the div container size after terminal is created.
        this.updateTerminalSize();
    },

    unmounted() {
        console.debug("Terminal " + this.name + " unmounted");

        window.removeEventListener("resize", this.onResizeEvent); // Remove the resize event listener from the window object.
        this.terminalResizeObserver?.disconnect();
        this.$root.unbindTerminal(this.endpoint, this.terminalName);
        this.terminal.dispose();
    },

    methods: {
        bind(endpoint, name) {
            // Workaround: normally this.name should be set, but it is not sometimes, so we use the parameter, but eventually this.name and name must be the same name
            if (name) {
                //this.$root.unbindTerminal(endpoint, name);
                this.$root.bindTerminal(endpoint, name, this.sink());
                console.debug("Terminal bound via parameter: " + name);
            } else if (this.terminalName) {
                //this.$root.unbindTerminal(this.endpoint, this.terminalName);
                this.$root.bindTerminal(this.endpoint, this.terminalName, this.sink());
                console.debug("Terminal bound: " + this.terminalName);
            } else {
                console.debug("Terminal name not set");
            }
        },

        /**
         * Start the shell, or attach to it if it is already running, and tell
         * it the size it is shown at
         */
        attach() {
            const attached = (res) => {
                if (!res.ok) {
                    this.$root.toastRes(res);
                    return;
                }

                // An agent from before per-tab consoles runs its one shared
                // console whatever it is asked for, and says nothing about it
                if (this.mode === "mainTerminal" && res.terminalName === undefined && this.terminalName !== this.name) {
                    this.$root.unbindTerminal(this.endpoint, this.terminalName);
                    this.consoleName = this.name;
                    this.bind();
                }

                // The shell starts out at whatever size the server picked, and
                // fitting only sizes this end. Anything that draws on the whole
                // screen, such as nano, ran off the bottom until the window
                // happened to be resized.
                this.syncSize();
            };

            if (this.mode === "mainTerminal") {
                this.$root.emitAgent(this.endpoint, "mainTerminal", this.terminalName, attached);
            } else {
                this.$root.emitAgent(this.endpoint, "joinContainerTerminal", this.stackName, this.serviceName, this.shell, attached);
            }
        },

        /**
         * Start over on a new connection: the screen as the server has it,
         * then attach again
         */
        reattach() {
            this.exited = false;
            this.terminal.reset();
            this.bind();
            this.attach();
        },

        /**
         * The shell has exited, by Ctrl+D or exit, or was found gone
         * @param {number} exitCode Its exit code
         */
        onExit(exitCode) {
            if (!this.acceptsInput || this.exited) {
                return;
            }

            console.debug(`Shell ${this.terminalName} exited with code ${exitCode}`);
            this.exited = true;
            this.terminal.write(RESET_AFTER_EXIT + "\r\n" + this.$t("terminalExitedPressAnyKey") + "\r\n");
        },

        clearTerminal() {
            this.terminal.clear();
            this.logFilter.clear();
            this.matchingLineCount = 0;
        },

        /**
         * Clear the screen, and the copy the server keeps for whoever joins
         * next
         */
        clearScreenAndBuffer() {
            this.$root.emitAgent(this.endpoint, "clearTerminal", this.terminalName, () => {});
            this.clearTerminal();
        },

        /**
         * What the socket mixin writes incoming output to.
         *
         * Bound instead of the xterm instance so a filter can see the lines it
         * is not currently showing.
         *
         * @returns {{write: (function(string): void), exit: (function(number): void)}} The sink to bind
         */
        sink() {
            return {
                write: (data) => this.write(data),
                exit: (exitCode) => this.onExit(exitCode),
            };
        },

        /**
         * Take one chunk of terminal output.
         *
         * @param {string} data Raw output, which may hold any number of lines
         * and may stop in the middle of one
         * @returns {void}
         */
        write(data) {
            if (!this.filterable) {
                // Nothing to filter by, so stay out of the way entirely
                this.terminal.write(data);
                return;
            }

            this.terminal.write(this.logFilter.write(data));
            this.matchingLineCount = this.logFilter.matchingLineCount;
        },

        interactiveTerminalConfig() {
            // Use onData (not onKey): mobile virtual keyboards/IME
            // composition deliver typed text via onData without ever
            // firing a keydown, so onKey alone misses that input.
            this.terminal.onData(data => {
                if (this.exited) {
                    // Any key starts a new shell, and is not typed into it
                    this.exited = false;
                    this.terminal.write("\r\n");
                    this.attach();
                    return;
                }

                // No answer is asked for. The server only sends one when
                // something is wrong, so every key left behind a callback that
                // was never called. A shell that has gone is reported with
                // terminalExit instead.
                this.$root.emitAgent(this.endpoint, "terminalInput", this.terminalName, data);
            });
        },

        /**
         * Update the terminal size to fit the container size.
         *
         * If the terminalFitAddOn is not created, creates it, loads it and then fits the terminal to the appropriate size.
         * It then addes an event listener to the window object to listen for resize events and calls the fit method of the terminalFitAddOn.
         */
        updateTerminalSize() {
            if (!Object.hasOwn(this, "terminalFitAddOn")) {
                this.terminalFitAddOn = new FitAddon();
                this.terminal.loadAddon(this.terminalFitAddOn);
                window.addEventListener("resize", this.onResizeEvent);

                // A terminal that is hidden when it mounts - the progress
                // terminal, and the log beside the editor while a stack is
                // being edited - is only laid out once it is revealed, and
                // nothing fits it at that point. Watch the container so the
                // fit happens when it actually gets a width.
                if (typeof ResizeObserver !== "undefined") {
                    this.terminalResizeObserver = new ResizeObserver(this.onContainerResize);
                    this.terminalResizeObserver.observe(this.$refs.terminal);
                }
            }
            this.fitTerminal();
        },

        /**
         * Fit the terminal to its container, unless the container has no size
         * to be fitted to.
         *
         * An element that is display:none - which is what v-show leaves behind
         * - has no width to read, and getComputedStyle answers with the
         * specified value rather than a used one. @xterm/addon-fit made that a
         * NaN column count, which fit() then refused to apply; since 0.12 it
         * reads the missing width as zero and resizes to its two column
         * minimum instead, which is where the terminal stays, because nothing
         * fits it again once it is shown. So do not fit what cannot be
         * measured, and leave it at the size it already has.
         *
         * @returns {boolean} whether the terminal was fitted
         */
        fitTerminal() {
            const container = this.$refs.terminal;

            if (!container || !this.terminalFitAddOn) {
                return false;
            }

            if (container.offsetWidth === 0 || container.offsetHeight === 0) {
                return false;
            }

            this.lastFitWidth = container.offsetWidth;
            this.terminalFitAddOn.fit();
            return true;
        },

        /**
         * Handles the container changing size, which includes it going from
         * hidden to shown - the point at which it has a width for the first
         * time.
         *
         * Only a change of width is acted on. The container of a terminal that
         * is not given a height of its own is sized by the terminal itself, so
         * refitting on its height would feed back into itself; the one case
         * where the height changes on its own, the window being resized, is
         * handled by onResizeEvent already.
         */
        onContainerResize() {
            const container = this.$refs.terminal;

            if (!container || container.offsetWidth === this.lastFitWidth) {
                return;
            }

            this.onResizeEvent();
        },

        /**
         * Handles the resize event of the terminal component.
         */
        onResizeEvent() {
            if (!this.fitTerminal()) {
                return;
            }

            this.sendSize();
        },

        /**
         * Fit the terminal if it can be measured, and tell the server its size
         * either way
         */
        syncSize() {
            this.fitTerminal();
            this.sendSize();
        },

        /**
         * Tell the server the size the terminal is shown at
         */
        sendSize() {
            this.$root.emitAgent(this.endpoint, "terminalResize", this.terminalName, this.terminal.rows, this.terminal.cols);
        },

        /**
         * Handle clipboard paste operation
         */
        async handlePaste() {
            try {
                const text = await navigator.clipboard.readText();
                if (text) {
                    this.pasteText(text);
                }
            } catch (error) {
                // Usually the browser's clipboard permission was refused. The
                // menu was already suppressed, so say how to paste instead.
                console.error("Failed to read from clipboard:", error);
                this.$root.toastError("clipboardBlocked");
            }
        },

        /**
         * Paste text into the terminal
         */
        pasteText(text) {
            // Hand it to xterm rather than emitting it raw, so it gets the same
            // newline normalisation and bracketed-paste framing as a paste the
            // browser performed itself. Without the framing a multi-line paste
            // is run line by line as it arrives instead of being held for the
            // user to confirm. xterm passes the result to onData, which is what
            // sends it to the server.
            this.terminal.paste(text);
        },

        /**
         * Handle right-click context menu for paste operation
         */
        handleContextMenu(event) {
            // Only handle paste for modes that support input
            if (!this.acceptsInput) {
                return;
            }

            // Without navigator.clipboard there is nothing to replace the menu
            // with, so suppressing it would only take away the one working way
            // to paste by mouse. Leave it to the browser, whose own Paste item
            // reaches xterm's paste handler.
            if (!navigator.clipboard?.readText) {
                return;
            }

            // Prevent default context menu
            event.preventDefault();
            this.handlePaste();
        },

        /**
         * Intercept Ctrl+C when text is selected so it copies instead of
         * interrupting the running command, and get out of the way of the
         * paste shortcuts entirely.
         *
         * Returning false tells xterm.js to swallow the key, so it never
         * reaches onData and no ^C is sent to the process. xterm bails out on
         * that verdict before it calls preventDefault(), so the browser still
         * performs the key's own default action - which is what makes the
         * paste case work: the browser pastes into xterm's focused helper
         * textarea and xterm's own paste handler picks the text up from the
         * resulting event. That event carries the clipboard even over plain
         * HTTP, where navigator.clipboard does not exist. Left to xterm, Ctrl+V
         * would instead be encoded as ^V and the default suppressed, so no
         * paste would ever happen.
         *
         * Cmd+C is deliberately not handled here, so on macOS it stays the
         * browser's own copy, which clearing the selection would break.
         *
         * @param {KeyboardEvent} event
         * @returns {boolean} false to swallow the key, true to let xterm handle it
         */
        handleCustomKeyEvent(event) {
            // Only the modifier the platform actually pastes with: this works
            // by letting the browser act on the key, so claiming one it does
            // not treat as paste would swallow it for nothing. On macOS Ctrl+V
            // is page-down, not paste, and Cmd+V is the real shortcut; the
            // other way round everywhere else. Shift is allowed through so
            // Ctrl+Shift+V is covered too, altKey is not, so AltGr+V still
            // types its character on Windows.
            //
            // The cost is that Ctrl+V can no longer send a literal ^V for
            // readline's quoted-insert, but it never could: it was already
            // bound to paste.
            //
            // Full-screen programs, which draw on the alternate screen, are
            // the exception: Ctrl+V means something to them (next page, in
            // nano), so there it is sent to the program and Ctrl+Shift+V
            // pastes, as in most terminal emulators. Cmd+V is never sent to a
            // program, so on macOS it always pastes.
            const isPasteShortcut = event.type === "keydown" &&
                !event.altKey &&
                (this.isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
                event.key.toLowerCase() === "v" &&
                (this.isMac || event.shiftKey || this.terminal.buffer.active.type !== "alternate");

            if (isPasteShortcut) {
                return false;
            }

            const isCopyShortcut = event.type === "keydown" &&
                event.ctrlKey &&
                !event.metaKey &&
                !event.altKey &&
                event.key.toLowerCase() === "c";

            if (isCopyShortcut && this.terminal.hasSelection()) {
                // Runs inside a real key event, so the execCommand fallback is
                // allowed to kick in on insecure origins. Copy before clearing:
                // clearSelection() also drops the DOM selection the browser's
                // own Ctrl+C would have used, so the copy has to be ours.
                //
                // The clipboard write is asynchronous, so the selection can only
                // be cleared once it has actually resolved. Clearing on the call
                // returning - which is all it used to wait for - threw the
                // selection away even when the write went on to fail, leaving
                // the key press with neither a copy nor a SIGINT to show for it.
                this.copyToClipboard(this.terminal.getSelection(), true).then((copied) => {
                    if (copied) {
                        // The text really is on the clipboard, so the selection
                        // has served its purpose and the next Ctrl+C can send
                        // SIGINT again instead of being swallowed by a stale
                        // selection. If it failed the selection is kept, so the
                        // copy can simply be tried again.
                        this.terminal.clearSelection();
                    }
                });

                // Returned synchronously: xterm needs the verdict now, and the
                // key is swallowed either way so a failed copy never turns into
                // an unintended interrupt.
                return false;
            }

            return true;
        },

        /**
         * Handle text selection in terminal - copy to clipboard
         */
        handleSelection() {
            const selectedText = this.terminal.getSelection();
            if (selectedText && selectedText.length > 0) {
                this.copyToClipboard(selectedText);
            }
        },

        /**
         * Copy text to clipboard
         *
         * navigator.clipboard only exists in a secure context. Dockge is
         * usually reached over plain HTTP on a LAN, where the whole clipboard
         * object is undefined, so this silently did nothing for most users.
         *
         * @param {string} text
         * @param {boolean} allowFallback Set by callers that run inside a real
         * user gesture (Ctrl+C). document.execCommand("copy") still works on
         * insecure origins, but only while the gesture is being handled, and
         * it briefly moves focus, so the copy-on-select path stays out of it.
         * @returns {Promise<boolean>} whether the text reached the clipboard.
         * Resolves only once the write has actually completed, so callers can
         * tell a real copy from one that was merely started.
         */
        async copyToClipboard(text, allowFallback = false) {
            if (navigator.clipboard?.writeText) {
                try {
                    await navigator.clipboard.writeText(text);
                    console.debug("Text copied to clipboard");
                    return true;
                } catch (error) {
                    // Denied permission, an unfocused document, a transient
                    // failure. The gesture is over by the time this resolves, so
                    // execCommand is no longer an option either.
                    console.error("Failed to copy to clipboard:", error);
                    return false;
                }
            }

            if (!allowFallback) {
                console.error("Clipboard API unavailable, text not copied");
                return false;
            }

            // Reached without having awaited anything, so this still runs inside
            // the key event and execCommand is allowed to work.
            return this.copyToClipboardFallback(text);
        },

        /**
         * Copy text to clipboard on origins where navigator.clipboard is not
         * available, by selecting the text in a throwaway textarea.
         *
         * @param {string} text
         * @returns {boolean} whether the copy command succeeded
         */
        copyToClipboardFallback(text) {
            const textarea = document.createElement("textarea");
            textarea.value = text;
            textarea.setAttribute("readonly", "");
            // Keep it off-screen so the page does not jump when it is focused.
            textarea.style.position = "fixed";
            textarea.style.top = "-9999px";
            textarea.style.opacity = "0";
            document.body.appendChild(textarea);

            const previouslyFocused = document.activeElement;
            let copied = false;

            try {
                textarea.select();
                copied = document.execCommand("copy");
            } catch (error) {
                console.error("Failed to copy to clipboard:", error);
            } finally {
                textarea.remove();

                // Focus has to go back to the terminal, otherwise the next
                // keystroke is typed into nothing.
                if (previouslyFocused instanceof HTMLElement) {
                    previouslyFocused.focus();
                }
            }

            return copied;
        },
    }
};
</script>

<style scoped lang="scss">
.main-terminal {
    height: 100%;
}

// Only when the filter bar is there: it and the terminal have to share the
// fixed height the page gives this box
.shadow-box.has-filter {
    display: flex;
    flex-direction: column;

    .main-terminal {
        flex: 1 1 auto;
        // Lets the terminal shrink inside the flex column rather than
        // overflowing the box it was given
        min-height: 0;
    }
}

.terminal-filter {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 0 0 auto;
    padding: 0 0 8px;

    .form-control {
        flex: 1 1 auto;
    }
}

.terminal-filter-icon {
    opacity: 0.6;
}

.terminal-filter-count {
    flex: 0 0 auto;
    font-size: 0.85em;
    opacity: 0.7;
    white-space: nowrap;
}
</style>

<style lang="scss">
.terminal {
    background-color: black !important;
    height: 100%;
}
</style>
