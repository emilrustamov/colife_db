<script setup>
import { computed } from 'vue';
import Sidebar from '../Pages/Directories/components/Sidebar.vue';
import { useAdminShell } from '../composables/useAdminShell';

const props = defineProps({
    activeKey: {
        type: String,
        default: null,
    },
});

const activeKeyRef = computed(() => props.activeKey);

const {
    inertiaPage,
    messages,
    locale,
    theme,
    t,
    translateMenuTitle,
    menu,
    selectedKey,
    hiddenKeys,
    settingsOpen,
    contactsExpanded,
    nestedExpanded,
    visibleTopLevelMenu,
    visibleContactsChildren,
    isContactsChildSelected,
    visibleChildrenOf,
    isNestedExpanded,
    isNestedChildSelected,
    setSettingsOpen,
    onSetItemVisible,
    selectDirectory,
    toggleLocale,
    toggleTheme,
    logout,
} = useAdminShell({ activeKey: activeKeyRef });
</script>

<template>
    <div class="ui-shell">
        <div class="ui-frame">
            <Sidebar
                :menu="menu"
                :visible-top-level-menu="visibleTopLevelMenu"
                :visible-contacts-children="visibleContactsChildren"
                :contacts-expanded="contactsExpanded"
                :is-contacts-child-selected="isContactsChildSelected"
                :nested-expanded="nestedExpanded"
                :visible-children-of="visibleChildrenOf"
                :is-nested-expanded="isNestedExpanded"
                :is-nested-child-selected="isNestedChildSelected"
                :selected-key="selectedKey"
                :hidden-keys="hiddenKeys"
                :settings-open="settingsOpen"
                :inertia-page="inertiaPage"
                :locale="locale"
                :theme="theme"
                :t="t"
                :messages="messages"
                :translate-menu-title="translateMenuTitle"
                :set-settings-open="setSettingsOpen"
                :set-item-visible="onSetItemVisible"
                :select-directory="selectDirectory"
                :toggle-locale="toggleLocale"
                :toggle-theme="toggleTheme"
                :logout="logout"
            />
            <div class="ui-page ui-scroll flex h-full min-h-0 flex-col overflow-y-auto lg:!h-full">
                <div class="flex min-h-0 flex-1 flex-col">
                    <slot />
                </div>
            </div>
        </div>
    </div>
</template>
