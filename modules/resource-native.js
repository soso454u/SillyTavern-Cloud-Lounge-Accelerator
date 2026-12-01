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
    const editor = document.getElementById('world_editor_select');
    const wasEditing = editor?.value === String(index);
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
    if (wasEditing) {
        editor.value = '';
        editor.dispatchEvent(new Event('change', { bubbles: true }));
    }
}

function rememberWorld(worldApi, name) {
    const names = worldApi.world_names;
    if (!Array.isArray(names) || names.includes(name)) return;
    const index = names.push(name) - 1;
    for (const id of ['world_info', 'world_editor_select']) {
        document.getElementById(id)?.append(new Option(name, String(index)));
    }
}

async function openNativeGroup(name) {
    const api = await import('../../../../group-chats.js');
    const groups = api.groups?.filter(group => group.chats?.includes(name)) ?? [];
    if (groups.length !== 1) throw new Error('酒馆无法确认此聊天关联的唯一群组');
    return { api, group: groups[0] };
}

function indexFor(scriptApi, avatar) {
    return scriptApi?.characters?.findIndex(character => character.avatar === avatar) ?? -1;
}

export async function prepareNativeEdit(action, { scriptApi, checkIdle }) {
    checkIdle();
    const { kind, name } = action;
    if (kind === 'character' || kind === 'chat') {
        const avatar = kind === 'character' ? name : action.avatar;
        if (typeof scriptApi?.selectCharacterById !== 'function' || indexFor(scriptApi, avatar) < 0) {
            throw new Error('酒馆角色列表中未找到对应角色');
        }
        if (kind === 'chat' && typeof scriptApi.openCharacterChat !== 'function') throw new Error('当前酒馆无法打开这份历史聊天');
        return async () => {
            checkIdle();
            const index = indexFor(scriptApi, avatar);
            if (index < 0) throw new Error('酒馆角色列表已变化');
            // Known native selection paths already populate the editor (and
            // notify extensions). Observe that boundary instead of populating
            // large character fields and notifying those extensions twice.
            const source = scriptApi.eventSource;
            const event = scriptApi.event_types?.CHARACTER_EDITOR_OPENED;
            let editorOpened = false;
            const onOpened = id => { if (id === index || id === String(index)) editorOpened = true; };
            const observe = kind === 'character' && event
                && typeof source?.on === 'function' && typeof source?.removeListener === 'function';
            // Native emit() awaits listeners but the editor does not await
            // emit(). A state-only first listener sees the boundary before an
            // extension can await; other listeners keep their relative order.
            if (observe) {
                if (typeof source.makeFirst === 'function') source.makeFirst(event, onOpened);
                else source.on(event, onOpened);
            }
            try {
                await scriptApi.selectCharacterById(index);
            } finally {
                if (observe) source.removeListener(event, onOpened);
            }
            if (scriptApi.characters[scriptApi.this_chid]?.avatar !== avatar) throw new Error('酒馆未确认切换角色');
            if (kind === 'chat' && scriptApi.getCurrentChatId?.() !== name) await scriptApi.openCharacterChat(name);
            else if (kind === 'character' && !editorOpened && typeof scriptApi.select_selected_character === 'function') scriptApi.select_selected_character(index, { switchMenu: true });
            if (kind === 'character' && !document.getElementById('rightNavHolder')?.classList.contains('openDrawer')) {
                document.getElementById('rightNavDrawerIcon')?.click();
            }
        };
    }
    if (kind === 'group-chat') {
        const { api, group } = await openNativeGroup(name);
        if (typeof api.openGroupChat !== 'function') throw new Error('当前酒馆无法打开这份群聊');
        return () => { checkIdle(); return api.openGroupChat(group.id, name); };
    }
    if (kind === 'world') {
        const api = await import('../../../../world-info.js');
        if (!api.world_names?.includes(name) || typeof api.openWorldInfoEditor !== 'function') throw new Error('酒馆世界书列表中未找到此文件');
        return () => {
            checkIdle();
            if (!api.world_names.includes(name)) throw new Error('酒馆世界书列表已变化');
            api.openWorldInfoEditor(name);
        };
    }
    if (kind === 'preset') {
        const { getPresetManager } = await import('../../../../preset-manager.js');
        const manager = getPresetManager(action.apiId);
        if (typeof manager?.selectPreset !== 'function' || manager.findPreset?.(name) == null) throw new Error('酒馆预设选择器中未找到此文件');
        return async () => {
            checkIdle();
            const value = manager.findPreset(name);
            if (value == null) throw new Error('酒馆预设列表已变化');
            await manager.selectPreset(value);
            const select = manager.select?.matches?.('select') ? manager.select : manager.select?.[0];
            const drawer = select?.closest('.drawer-content');
            if (drawer && !drawer.classList.contains('openDrawer')) drawer.parentElement?.querySelector('.drawer-icon')?.click();
            select?.scrollIntoView({ block: 'nearest' });
            select?.focus({ preventScroll: true });
        };
    }
    throw new Error('酒馆未提供此项目的编辑入口');
}

export async function prepareNativeDelete(action, { scriptApi, checkIdle, getRequestHeaders, deletingCharacter, standaloneWorld, removedAvatars }) {
    checkIdle();
    const { kind, name } = action;
    if (kind === 'chat' || kind === 'group-chat') {
        const checkChat = () => {
            checkIdle();
            if (name === scriptApi?.getCurrentChatId?.()) throw new Error('当前聊天受保护，请先切换聊天');
        };
        checkChat();
        if (kind === 'chat') {
            if (action.orphan) {
                const checkOrphan = () => {
                    if (typeof scriptApi?.getCurrentChatId !== 'function') throw new Error('酒馆无法确认当前聊天');
                    checkChat();
                    if (indexFor(scriptApi, action.avatar) >= 0) throw new Error('酒馆列表仍有对应角色，请刷新后重新预览');
                };
                checkOrphan();
                return async execute => {
                    checkOrphan();
                    await execute();
                    await scriptApi.eventSource?.emit(scriptApi.event_types.CHAT_DELETED, name);
                };
            }
            const index = indexFor(scriptApi, action.avatar);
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
        const { api, group } = await openNativeGroup(name);
        if (typeof api.deleteGroupChatByName !== 'function') throw new Error('当前酒馆无法删除这份群聊');
        return async () => {
            checkChat();
            if (!group.chats.includes(name)) throw new Error('群组聊天列表已变化');
            await api.deleteGroupChatByName(group.id, name);
        };
    }
    if (kind === 'character') {
        const groupApi = await import('../../../../group-chats.js');
        const requireInactive = () => {
            checkIdle();
            const selected = groupApi.selected_group;
            const group = selected && groupApi.groups?.find(item => String(item.id) === String(selected));
            if (scriptApi?.characters?.[scriptApi.this_chid]?.avatar === name || selected && (!Array.isArray(group?.members) || group.members.includes(name))) {
                throw new Error('角色正在当前聊天中使用，请先切换聊天');
            }
            if (typeof scriptApi?.printCharacters !== 'function' || typeof scriptApi.setCharacterId !== 'function') {
                throw new Error('酒馆未提供角色列表刷新接口');
            }
        };
        requireInactive();
        return async execute => {
            requireInactive();
            // Preserve the rest of the native list and active chat. A full
            // /characters/all would allocate every card again after one unlink.
            const result = await execute();
            if (result?.savedEmbeddedWorld) {
                void import('../../../../world-info.js').then(api => rememberWorld(api, result.savedEmbeddedWorld)).catch(() => {});
            }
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
        const power_user = standaloneWorld ? null : (await import('../../../../power-user.js')).power_user;
        const checkLiveReferences = () => {
            checkIdle();
            if (standaloneWorld) return;
            const cardWasRemoved = avatar => removedAvatars?.has(avatar) && indexFor(scriptApi, avatar) < 0;
            const editorAvatar = document.getElementById('avatar_url_pole')?.value;
            const editorReferencesWorld = document.getElementById('character_world')?.value === name
                && (scriptApi.menu_type === 'create' || !cardWasRemoved(editorAvatar));
            const linkedCard = scriptApi.characters?.find(character => character.data?.extensions?.world === name);
            const extra = worldApi.world_info?.charLore?.find(row => row.extraBooks?.includes(name) && !cardWasRemoved(row.name + '.png'));
            let source;
            if (linkedCard) source = `角色卡「${linkedCard.name || linkedCard.avatar}」`;
            else if (extra) source = `角色「${extra.name}」的附加世界书设置`;
            else if (worldApi.selected_world_info?.includes(name)) source = '全局世界书设置';
            else if (scriptApi.chat_metadata?.world_info === name) source = '当前聊天';
            else if (editorReferencesWorld) source = '原生角色编辑器';
            else if (power_user?.persona_description_lorebook === name
                || Object.values(power_user?.persona_descriptions ?? {}).some(persona => persona?.lorebook === name)) source = 'Persona 设置';
            if (source) {
                throw new Error(`仍被${source}引用，已保留这本世界书。可到世界书列表单独删除。`);
            }
            const picker = document.getElementById('world_editor_select');
            if (!removedAvatars?.size && picker && picker.value !== '' && worldApi.world_names?.[Number(picker.value)] === name) {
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
            if (manager.getSelectedPresetName?.() === name) throw new Error('此预设正在使用，请先切换预设');
            return manager.deletePreset(name);
        };
    }
    throw new Error('酒馆未提供此项目的原生管理操作');
}
