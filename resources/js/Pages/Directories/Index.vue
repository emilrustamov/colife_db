<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { router, usePage } from '@inertiajs/vue3';
import Sidebar from './components/Sidebar.vue';
import TablePanel from './components/TablePanel.vue';
import DiskPanel from './components/DiskPanel.vue';
import CardDrawer from './components/CardDrawer.vue';
import UserModal from './components/UserModal.vue';
import RoleModal from './components/RoleModal.vue';
import { useAppPreferences } from '../../composables/useAppPreferences';
import { useUsersCrud } from './composables/useUsersCrud';
import { useDirectoryTable } from './composables/useDirectoryTable';
import { useRolesCrud } from './composables/useRolesCrud';
import { useDirectoryNavigation } from './composables/useDirectoryNavigation';
import { useDirectoryData } from './composables/useDirectoryData';
import { directoryMessages } from './i18n/directoryMessages';

const perPage = 50;
let searchDebounceId = null;
const skipSearchRefetch = ref(false);
const initialRecordId = ref(null);

const inertiaPage = usePage();

const props = defineProps({
    directories: {
        type: Array,
        default: () => [],
    },
    initialDirectoryKey: {
        type: String,
        default: null,
    },
});

const adminMenu = computed(() => {
    const shared = inertiaPage.props.adminMenu;
    return Array.isArray(shared) && shared.length > 0 ? shared : props.directories;
});

const {
    menu,
    selectedKey,
    hiddenKeys,
    settingsOpen,
    contactsExpanded,
    nestedExpanded,
    visibleMenu,
    visibleTopLevelMenu,
    visibleContactsChildren,
    isContactsChildSelected,
    visibleChildrenOf,
    isNestedExpanded,
    isNestedChildSelected,
    isLinkItem,
    loadHiddenKeys,
    syncSelectedKey,
    selectDirectory,
    setItemVisible,
} = useDirectoryNavigation({
    directories: adminMenu,
    router,
});
const canManageUsers = computed(() => inertiaPage.props.auth?.user?.can?.manageUsers === true);
const canEditUsers = computed(() => inertiaPage.props.auth?.user?.can?.editUsers === true);
const canDeleteUsers = computed(() => inertiaPage.props.auth?.user?.can?.deleteUsers === true);
const canAccessUsersAdmin = computed(() => canManageUsers.value || canEditUsers.value || canDeleteUsers.value);
const canManageRoles = computed(() => inertiaPage.props.auth?.user?.can?.manageRoles === true);
const currentUserId = computed(() => inertiaPage.props.auth?.user?.id ?? null);
const isUsersDirectory = computed(() => selectedKey.value === 'users');
const isRolesDirectory = computed(() => selectedKey.value === 'roles');
const isDiskDirectory = computed(() => selectedKey.value === 'disk');
let tableScrollResizeObserver = null;
const { locale, theme, initLocale, initTheme, toggleLocale, toggleTheme, t } = useAppPreferences();

const fieldItemKey = (f) => f;

const columnOrderStorageKey = (directoryKey) => {
    const userId = inertiaPage.props.auth?.user?.id ?? '0';

    return `colife.directoryColumns.v1.${userId}.${directoryKey}`;
};

const mergeOrderedFields = (apiFields, directoryKey) => {
    if (!directoryKey || apiFields.length === 0) {
        return [...apiFields];
    }

    let saved = [];

    try {
        const raw = localStorage.getItem(columnOrderStorageKey(directoryKey));
        saved = raw ? JSON.parse(raw) : [];
    } catch {
        saved = [];
    }

    if (!Array.isArray(saved) || saved.length === 0) {
        return [...apiFields];
    }

    const set = new Set(apiFields);
    const out = saved.filter((f) => set.has(f));

    for (const f of apiFields) {
        if (!out.includes(f)) {
            out.push(f);
        }
    }

    return out;
};

const persistColumnOrder = () => {
    const key = selectedKey.value;

    if (!key || orderedFields.value.length === 0) {
        return;
    }

    try {
        localStorage.setItem(columnOrderStorageKey(key), JSON.stringify(orderedFields.value));
    } catch {
        /* quota */
    }
};

const messages = directoryMessages;

const translateMenuTitle = (key, fallback) => {
    const translated = t(messages, key);
    return translated === key ? fallback : translated;
};

const {
    selectedId,
    loading,
    rowDetailLoading,
    cardModalOpen,
    cardModalTab,
    query,
    rows,
    fields,
    form,
    timeline,
    page,
    sortField,
    sortDir,
    paginationMeta,
    directoryDetail,
    orderedFields,
    current,
    rowPrimaryKey,
    fetchRows,
    closeCardModal,
    loadList,
    toggleSort,
    goPage,
    selectRow,
    markRowSelected,
    renderValue,
    relatedCardOpen,
    relatedCardLoading,
    relatedCardTab,
    relatedForm,
    relatedTimeline,
    relatedDirectory,
    closeRelatedCard,
    openLinkedRecord,
} = useDirectoryData({
    selectedKey,
    menu,
    perPage,
});

const loadDirectoryList = (skipRefetchFlag) => {
    if (selectedKey.value === 'disk' || isLinkItem(selectedKey.value)) {
        return Promise.resolve();
    }

    return loadList(skipRefetchFlag);
};

const escapeHtml = (s) =>
    String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const highlightHtml = (value, search) => {
    const text = renderValue(value);
    const q = search.trim();
    const escaped = escapeHtml(text);

    if (!q) {
        return escaped;
    }

    try {
        return escaped.replace(
            new RegExp(`(${escapeRegex(q)})`, 'gi'),
            '<mark class="rounded bg-brand-soft px-0.5 text-ink">$1</mark>',
        );
    } catch {
        return escaped;
    }
};


const {
    tableScrollRef,
    showTableScrollLeft,
    showTableScrollRight,
    updateTableScrollHints,
    stopAutoTableScroll,
    startAutoTableScroll,
    nudgeTableScroll,
    setTableScrollRef,
} = useDirectoryTable();

const {
    userModalOpen,
    editingUserId,
    userForm,
    roleOptions,
    userAdminError,
    userAdminSaving,
    openCreateUserModal,
    openEditUserModal,
    closeUserModal,
    setUserRole,
    submitUser,
    deleteUserFromModal,
} = useUsersCrud({
    canManageUsers,
    canEditUsers,
    canDeleteUsers,
    currentUserId,
    rowPrimaryKey,
    fetchRows,
    t,
    messages,
});

const {
    roleModalOpen,
    editingRoleId,
    roleForm,
    permissionOptions,
    roleAdminError,
    roleAdminSaving,
    openCreateRoleModal,
    openEditRoleModal,
    closeRoleModal,
    toggleRolePermission,
    setRolePermissionGroup,
    submitRole,
    deleteRoleFromModal,
} = useRolesCrud({
    canManageRoles,
    rowPrimaryKey,
    fetchRows,
    t,
    messages,
});


const handleRowDblClick = (row) => {
    if (isUsersDirectory.value && canEditUsers.value) {
        openEditUserModal(row);
        return;
    }

    if (isRolesDirectory.value && canManageRoles.value) {
        openEditRoleModal(row);
        return;
    }

    selectRow(row);
};


const logout = () => {
    router.post('/logout');
};

const setUrlRecordParam = (recordId) => {
    if (typeof window === 'undefined') {
        return;
    }

    const url = new URL(window.location.href);
    if (recordId === null || recordId === undefined || String(recordId).trim() === '') {
        url.searchParams.delete('record');
    } else {
        url.searchParams.set('record', String(recordId));
    }

    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
};

const setOrderedFields = (value) => {
    orderedFields.value = value;
};

const setQuery = (value) => {
    query.value = value;
};

const setSettingsOpen = (value) => {
    settingsOpen.value = value;
};

const setCardModalTab = (value) => {
    cardModalTab.value = value;
};

const setRelatedCardTab = (value) => {
    relatedCardTab.value = value;
};

const goRoles = () => {
    router.get('/directories/roles');
};

const goUsers = () => {
    router.get('/directories/users');
};

const onSetItemVisible = (key, visible) => {
    const prevSelectedKey = selectedKey.value;
    setItemVisible(key, visible);
    syncSelectedKey();
    if (selectedKey.value !== prevSelectedKey) {
        loadDirectoryList(skipSearchRefetch);
    }
};

onMounted(() => {
    initLocale();
    initTheme();
    if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        const record = (url.searchParams.get('record') ?? '').trim();
        initialRecordId.value = record === '' ? null : record;
    }
    loadHiddenKeys();
    selectedKey.value = props.initialDirectoryKey;
    syncSelectedKey();
    if (selectedKey.value) {
        loadDirectoryList(skipSearchRefetch).then(() => {
            if (initialRecordId.value !== null && selectedKey.value !== 'disk') {
                selectRow(initialRecordId.value);
            }
        });
    }
    nextTick(() => {
        const el = tableScrollRef.value;

        if (el && typeof ResizeObserver !== 'undefined') {
            tableScrollResizeObserver = new ResizeObserver(() => updateTableScrollHints());
            tableScrollResizeObserver.observe(el);
        }

        updateTableScrollHints();
    });
});

watch(
    () => props.directories,
    (value) => {
        menu.value = value;
        const prevSelectedKey = selectedKey.value;
        selectedKey.value = props.initialDirectoryKey;
        syncSelectedKey();
        if (selectedKey.value !== prevSelectedKey) {
            loadDirectoryList(skipSearchRefetch);
        }
    },
);

watch(
    () => props.initialDirectoryKey,
    (value) => {
        const prevSelectedKey = selectedKey.value;
        selectedKey.value = value;
        syncSelectedKey();
        if (selectedKey.value !== prevSelectedKey) {
            loadDirectoryList(skipSearchRefetch);
        }
    },
);

watch(
    () => [cardModalOpen.value, selectedId.value, selectedKey.value],
    () => {
        if (!selectedKey.value) {
            return;
        }

        if (cardModalOpen.value && selectedId.value !== null) {
            setUrlRecordParam(selectedId.value);
            return;
        }

        setUrlRecordParam(null);
    },
);

watch(query, () => {
    if (skipSearchRefetch.value || !current.value) {
        return;
    }

    clearTimeout(searchDebounceId);

    searchDebounceId = setTimeout(() => {
        page.value = 1;
        fetchRows();
    }, 320);
});

watch(
    () => [fields.value, selectedKey.value],
    () => {
        const dirKey = selectedKey.value;
        const f = fields.value;

        if (!dirKey || f.length === 0) {
            orderedFields.value = [];

            return;
        }

        orderedFields.value = mergeOrderedFields([...f], dirKey);
    },
);

watch([rows, orderedFields, selectedKey], () => {
    nextTick(() => updateTableScrollHints());
});

onBeforeUnmount(() => {
    stopAutoTableScroll();

    if (tableScrollResizeObserver) {
        tableScrollResizeObserver.disconnect();
        tableScrollResizeObserver = null;
    }
});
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

                <DiskPanel
                    v-if="isDiskDirectory"
                    :t="t"
                    :messages="messages"
                />
                <TablePanel
                    v-else
                    :menu="menu"
                    :pagination-meta="paginationMeta"
                    :rows="rows"
                    :loading="loading"
                    :current="current"
                    :messages="messages"
                    :t="t"
                    :translate-menu-title="translateMenuTitle"
                    :is-users-directory="isUsersDirectory"
                    :is-roles-directory="isRolesDirectory"
                    :can-manage-users="canManageUsers"
                    :can-access-users-admin="canAccessUsersAdmin"
                    :can-manage-roles="canManageRoles"
                    :query="query"
                    :show-table-scroll-left="showTableScrollLeft"
                    :show-table-scroll-right="showTableScrollRight"
                    :ordered-fields="orderedFields"
                    :field-item-key="fieldItemKey"
                    :sort-field="sortField"
                    :sort-dir="sortDir"
                    :selected-id="selectedId"
                    :row-primary-key="rowPrimaryKey"
                    :highlight-html="highlightHtml"
                    :go-page="goPage"
                    :go-roles="goRoles"
                    :go-users="goUsers"
                    :open-create-user-modal="openCreateUserModal"
                    :open-create-role-modal="openCreateRoleModal"
                    :set-query="setQuery"
                    :start-auto-table-scroll="startAutoTableScroll"
                    :stop-auto-table-scroll="stopAutoTableScroll"
                    :nudge-table-scroll="nudgeTableScroll"
                    :update-table-scroll-hints="updateTableScrollHints"
                    :set-table-scroll-ref="setTableScrollRef"
                    :set-ordered-fields="setOrderedFields"
                    :persist-column-order="persistColumnOrder"
                    :toggle-sort="toggleSort"
                    :mark-row-selected="markRowSelected"
                    :handle-row-dbl-click="handleRowDblClick"
                    :open-linked-cell="openLinkedRecord"
                />
        </div>
        <CardDrawer
            :card-modal-open="cardModalOpen"
            :menu-length="menu.length"
            :current="current"
            :card-modal-tab="cardModalTab"
            :row-detail-loading="rowDetailLoading"
            :form="form"
            :timeline="timeline"
            :messages="messages"
            :t="t"
            :translate-menu-title="translateMenuTitle"
            :close-card-modal="closeCardModal"
            :set-card-modal-tab="setCardModalTab"
            :render-value="renderValue"
            :open-linked-record="openLinkedRecord"
        />
        <CardDrawer
            :card-modal-open="relatedCardOpen"
            :menu-length="menu.length"
            :current="relatedDirectory"
            :card-modal-tab="relatedCardTab"
            :row-detail-loading="relatedCardLoading"
            :form="relatedForm"
            :timeline="relatedTimeline"
            :messages="messages"
            :t="t"
            :translate-menu-title="translateMenuTitle"
            :close-card-modal="closeRelatedCard"
            :set-card-modal-tab="setRelatedCardTab"
            :render-value="renderValue"
            :open-linked-record="openLinkedRecord"
            overlay
        />
        <UserModal
            :user-modal-open="userModalOpen"
            :editing-user-id="editingUserId"
            :current-user-id="currentUserId"
            :can-edit-users="canEditUsers"
            :can-delete-users="canDeleteUsers"
            :user-admin-saving="userAdminSaving"
            :user-admin-error="userAdminError"
            :user-form="userForm"
            :role-options="roleOptions"
            :messages="messages"
            :t="t"
            :close-user-modal="closeUserModal"
            :set-user-role="setUserRole"
            :delete-user-from-modal="deleteUserFromModal"
            :submit-user="submitUser"
        />
        <RoleModal
            :role-modal-open="roleModalOpen"
            :editing-role-id="editingRoleId"
            :role-admin-saving="roleAdminSaving"
            :role-admin-error="roleAdminError"
            :role-form="roleForm"
            :permission-options="permissionOptions"
            :messages="messages"
            :t="t"
            :close-role-modal="closeRoleModal"
            :toggle-role-permission="toggleRolePermission"
            :set-role-permission-group="setRolePermissionGroup"
            :delete-role-from-modal="deleteRoleFromModal"
            :submit-role="submitRole"
        />
    </div>
</template>
