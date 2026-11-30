async function postNative(getRequestHeaders, endpoint, body) {
    const response = await fetch(endpoint, {
        method: 'POST', headers: { ...getRequestHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body), credentials: 'same-origin', cache: 'no-store',
    });
    if (!response.ok) throw new Error('酒馆未确认删除');
    return response;
}

function forgetWorld(worldApi, name) {
    worldApi.worldInfoCache.delete(name);
    const index = worldApi.world_names.indexOf(name);
    if (index < 0) return;
    for (const id of ['world_info', 'world_editor_select']) {
        const select = document.getElementById(id);
        for (const option of Array.from(select?.options ?? [])) {
            if (!/^\d+$/u.test(option.value)) continue;
            const value = Number(option.value);
            if (value === index) option.remove();
            else if (value > index) option.value = String(value - 1);
        }
    }
    worldApi.world_names.splice(index, 1);
}

export async function prepareNativeDelete(action, { scriptApi, checkIdle, getRequestHeaders, deletingCharacter }) {
    checkIdle();
    const { kind, name } = action;
    if (kind === 'chat' || kind === 'group-chat') {
        const checkChat = () => {
            checkIdle();
            if (name === scriptApi.getCurrentChatId?.()) throw new Error('当前聊天受保护，请先切换聊天');
        };
        checkChat();
        if (kind === 'chat') {
            const index = scriptApi.characters?.findIndex(character => character.avatar === action.avatar) ?? -1;
            if (index < 0 || typeof scriptApi.deleteCharacterChatByName !== 'function') throw new Error('酒馆无法确认此聊天关联的角色');
            return async () => {
                checkChat();
                if (scriptApi.characters[index]?.avatar !== action.avatar) throw new Error('角色列表已变化');
                if (deletingCharacter) {
                    // The card is removed after this chat. Do not rewrite its
                    // saved chat pointer and invalidate its confirmation stamp.
                    await postNative(getRequestHeaders, '/api/chats/delete', { avatar_url: action.avatar, chatfile: name + '.jsonl' });
                    await scriptApi.eventSource?.emit(scriptApi.event_types.CHAT_DELETED, name);
                } else await scriptApi.deleteCharacterChatByName(String(index), name);
            };
        }
        const api = await import('../../../../group-chats.js');
        const groups = api.groups?.filter(group => group.chats?.includes(name)) ?? [];
        if (groups.length !== 1 || typeof api.deleteGroupChatByName !== 'function') throw new Error('酒馆无法确认此聊天关联的唯一群组');
        return async () => {
            checkChat();
            if (!groups[0].chats.includes(name)) throw new Error('群组聊天列表已变化');
            await api.deleteGroupChatByName(groups[0].id, name);
        };
    }
    if (kind === 'character') {
        const groupApi = await import('../../../../group-chats.js');
        const requireInactive = () => {
            checkIdle();
            if (scriptApi.characters?.[scriptApi.this_chid]?.avatar === name || groupApi.selected_group) {
                throw new Error('请先离开此角色或当前群聊');
            }
            if (typeof scriptApi.printCharacters !== 'function' || typeof scriptApi.setCharacterId !== 'function') {
                throw new Error('酒馆未提供角色列表刷新接口');
            }
        };
        requireInactive();
        return async execute => {
            requireInactive();
            // Preserve the rest of the native list and active chat. A full
            // /characters/all would allocate every card again after one unlink.
            await execute();
            const id = scriptApi.characters.findIndex(item => item.avatar === name);
            if (id < 0) return true;
            const active = Number(scriptApi.this_chid);
            const [character] = scriptApi.characters.splice(id, 1);
            if (active > id) scriptApi.setCharacterId(active - 1);
            await scriptApi.eventSource?.emit(scriptApi.event_types.CHARACTER_DELETED, { id, character });
            await scriptApi.printCharacters(true);
            return true;
        };
    }
    if (kind === 'world') {
        const worldApi = await import('../../../../world-info.js');
        const { power_user } = await import('../../../../power-user.js');
        const checkLiveReferences = () => {
            checkIdle();
            if (worldApi.selected_world_info?.includes(name) || scriptApi.chat_metadata?.world_info === name
                || worldApi.world_info?.charLore?.some(row => row.extraBooks?.includes(name))
                || scriptApi.characters?.some(character => character.data?.extensions?.world === name)
                || document.getElementById('character_world')?.value === name
                || power_user?.persona_description_lorebook === name
                || Object.values(power_user?.persona_descriptions ?? {}).some(persona => persona?.lorebook === name)) {
                throw new Error('当前页面仍有世界书引用，请先解除引用并保存');
            }
            const picker = document.getElementById('world_editor_select');
            if (picker && picker.value !== '' && worldApi.world_names?.[Number(picker.value)] === name) {
                throw new Error('请先关闭或切换正在编辑的世界书');
            }
            return true;
        };
        checkLiveReferences();
        return async execute => {
            checkLiveReferences();
            await execute();
            // Native updateWorldInfoList reads the full /settings/get payload.
            // Only the removed name and its two indexed pickers changed.
            forgetWorld(worldApi, name);
            return true;
        };
    }
    if (kind === 'preset') {
        const { getPresetManager } = await import('../../../../preset-manager.js');
        const manager = getPresetManager(action.apiId);
        if (!manager?.getAllPresets?.().includes(name) || typeof manager.deletePreset !== 'function') throw new Error('酒馆未加载该类型的预设');
        return async () => {
            checkIdle();
            if (!manager.getAllPresets().includes(name)) throw new Error('预设列表已变化');
            return manager.deletePreset(name);
        };
    }
    throw new Error('酒馆未提供此项目的原生管理操作');
}
