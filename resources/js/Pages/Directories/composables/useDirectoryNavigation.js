import { computed, ref, unref } from 'vue';
import { NESTED_MENU_CHILDREN } from '../menuGroups';

const NESTED_EXPANDED_KEY = 'colife.sidebar.nestedExpanded';

/**
 * @returns {Record<string, boolean>}
 */
const readNestedExpanded = () => {
    if (typeof window === 'undefined') {
        return {};
    }

    try {
        const raw = window.sessionStorage.getItem(NESTED_EXPANDED_KEY);
        const parsed = raw ? JSON.parse(raw) : {};
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
};

/**
 * @param {Record<string, boolean>} value
 * @returns {void}
 */
const writeNestedExpanded = (value) => {
    if (typeof window === 'undefined') {
        return;
    }

    try {
        window.sessionStorage.setItem(NESTED_EXPANDED_KEY, JSON.stringify(value));
    } catch {
        /* quota */
    }
};

export const useDirectoryNavigation = ({ directories, router, hiddenKeysStorageKey = 'colife.directories.hiddenKeys' }) => {
    const selectedKey = ref(null);
    const hiddenKeys = ref([]);
    const settingsOpen = ref(false);
    const nestedExpanded = ref(readNestedExpanded());

    const nestedChildKeys = Object.values(NESTED_MENU_CHILDREN).flat();
    const nestedParentKeys = Object.keys(NESTED_MENU_CHILDREN);

    const menu = computed(() => {
        const source = unref(directories);
        return Array.isArray(source) ? source : [];
    });

    const visibleMenu = computed(() => menu.value.filter((item) => !hiddenKeys.value.includes(item.key)));
    const visibleTopLevelMenu = computed(() =>
        visibleMenu.value.filter((item) => !nestedChildKeys.includes(item.key)),
    );

    /**
     * @param {string} parentKey
     * @returns {Array<{ key: string, title?: string, icon?: string, href?: string }>}
     */
    const visibleChildrenOf = (parentKey) => {
        const keys = NESTED_MENU_CHILDREN[parentKey] || [];
        return visibleMenu.value.filter((item) => keys.includes(item.key));
    };

    const visibleContactsChildren = computed(() => visibleChildrenOf('contacts'));
    const isContactsChildSelected = computed(() =>
        (NESTED_MENU_CHILDREN.contacts || []).includes(selectedKey.value),
    );

    const contactsExpanded = computed({
        get: () => Boolean(nestedExpanded.value.contacts),
        set: (value) => {
            nestedExpanded.value = { ...nestedExpanded.value, contacts: Boolean(value) };
            writeNestedExpanded(nestedExpanded.value);
        },
    });

    /**
     * @param {string|null} key
     * @returns {{ key: string, href?: string }|null}
     */
    const findMenuItem = (key) => menu.value.find((item) => item.key === key) ?? null;

    /**
     * @param {string|null} key
     * @returns {boolean}
     */
    const isLinkItem = (key) => {
        const item = findMenuItem(key);
        return typeof item?.href === 'string' && item.href.trim() !== '';
    };

    /**
     * @param {string} parentKey
     * @returns {boolean}
     */
    const isNestedParent = (parentKey) => nestedParentKeys.includes(parentKey);

    /**
     * @param {string} parentKey
     * @returns {boolean}
     */
    const isNestedExpanded = (parentKey) => Boolean(nestedExpanded.value[parentKey]);

    /**
     * @param {string} parentKey
     * @returns {boolean}
     */
    const isNestedChildSelected = (parentKey) =>
        (NESTED_MENU_CHILDREN[parentKey] || []).includes(selectedKey.value);

    /**
     * @param {string} parentKey
     * @param {boolean} [force]
     * @returns {void}
     */
    const toggleNested = (parentKey, force = undefined) => {
        const next = force === undefined ? !nestedExpanded.value[parentKey] : Boolean(force);
        nestedExpanded.value = { ...nestedExpanded.value, [parentKey]: next };
        writeNestedExpanded(nestedExpanded.value);
    };

    const loadHiddenKeys = () => {
        if (typeof window === 'undefined') {
            return;
        }

        try {
            const raw = window.localStorage.getItem(hiddenKeysStorageKey);
            const parsed = raw ? JSON.parse(raw) : [];
            hiddenKeys.value = Array.isArray(parsed) ? parsed : [];
        } catch {
            hiddenKeys.value = [];
        }
    };

    const syncSelectedKey = () => {
        const visible = visibleMenu.value;
        if (visible.some((item) => item.key === selectedKey.value)) {
            for (const [parentKey, children] of Object.entries(NESTED_MENU_CHILDREN)) {
                if (children.includes(selectedKey.value)) {
                    toggleNested(parentKey, true);
                }
            }
            return;
        }

        selectedKey.value = visible.find((item) => !item.href)?.key ?? visible[0]?.key ?? null;
    };

    /**
     * @param {string} key
     * @param {boolean} [toggleNestedExpansion]
     * @returns {void}
     */
    const selectDirectory = (key, toggleNestedExpansion = false) => {
        if (toggleNestedExpansion && isNestedParent(key)) {
            toggleNested(key);
        }

        if (!key) {
            return;
        }

        const item = findMenuItem(key);
        const href = typeof item?.href === 'string' ? item.href.trim() : '';
        const visitOptions = { preserveScroll: true };

        if (href !== '') {
            if (key === selectedKey.value && typeof window !== 'undefined') {
                const current = `${window.location.pathname}${window.location.search}`;
                if (current === href || window.location.pathname.startsWith(href.split('?')[0])) {
                    return;
                }
            }

            selectedKey.value = key;
            if (isNestedParent(key)) {
                toggleNested(key, true);
            }
            router.get(href, {}, visitOptions);
            return;
        }

        if (key === selectedKey.value) {
            return;
        }

        router.get(`/directories/${key}`, {}, visitOptions);
    };

    const setItemVisible = (key, visible) => {
        if (visible) {
            hiddenKeys.value = hiddenKeys.value.filter((itemKey) => itemKey !== key);
        } else if (!hiddenKeys.value.includes(key)) {
            hiddenKeys.value = [...hiddenKeys.value, key];
        }

        window.localStorage.setItem(hiddenKeysStorageKey, JSON.stringify(hiddenKeys.value));
    };

    return {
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
        isNestedParent,
        isNestedExpanded,
        isNestedChildSelected,
        isLinkItem,
        findMenuItem,
        loadHiddenKeys,
        syncSelectedKey,
        selectDirectory,
        setItemVisible,
        toggleNested,
    };
};
