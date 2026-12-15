<template>
    <div>
        <div class="my-4">
            <label for="language" class="form-label">
                {{ $t("Language") }}
            </label>
            <select id="language" v-model="$root.language" class="form-select">
                <option
                    v-for="(lang, i) in $i18n.availableLocales"
                    :key="`Lang${i}`"
                    :value="lang"
                >
                    {{ $i18n.messages[lang].languageName }}
                </option>
            </select>
        </div>
        <!-- Full Width Log -->
        <div class="my-4">
            <label class="form-label">{{ $t("stackLogLayout") }}</label>
            <div class="form-check form-switch">
                <input
                    id="fullWidthLog"
                    v-model="$root.fullWidthLog"
                    class="form-check-input"
                    type="checkbox"
                />
                <label class="form-check-label" for="fullWidthLog">
                    {{ $t("fullWidthLog") }}
                </label>
            </div>
            <div class="form-text">{{ $t("fullWidthLogDescription") }}</div>
        </div>

        <div class="my-4">
            <label class="form-label">{{ $t("Theme") }}</label>
            <div>
                <div class="segmented" role="radiogroup" :aria-label="$t('Theme')">
                    <input id="theme-auto" v-model="$root.userTheme" type="radio" name="theme" value="auto" />
                    <label for="theme-auto">{{ $t("Auto") }}</label>
                    <input id="theme-light" v-model="$root.userTheme" type="radio" name="theme" value="light" />
                    <label for="theme-light">{{ $t("Light") }}</label>
                    <input id="theme-dark" v-model="$root.userTheme" type="radio" name="theme" value="dark" />
                    <label for="theme-dark">{{ $t("Dark") }}</label>
                </div>
            </div>
            <div class="form-text">{{ $t("themeDescription") }}</div>
        </div>
    </div>
</template>

<script>
export default {

};
</script>

<style lang="scss" scoped>
@import "../../styles/vars.scss";

.btn-check:active + .btn-outline-primary,
.btn-check:checked + .btn-outline-primary,
.btn-check:hover + .btn-outline-primary {
    color: #fff;

    .dark & {
        color: #000;
    }
}

.dark {
    .list-group-item {
        background-color: $dark-bg2;
        color: $dark-font-color;
    }
}
</style>
