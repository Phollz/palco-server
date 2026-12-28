export type MaybeNavigator = { mediaDevices?: { getDisplayMedia?: unknown } };

export const canShare = (navigator: MaybeNavigator): boolean => typeof navigator.mediaDevices?.getDisplayMedia === 'function';
