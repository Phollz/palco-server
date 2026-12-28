import type { RoomMember, ViewQuality } from '../../src/protocol.js';

export type Request = { id: string; nickname: string };
export type LinkState = 'connecting' | 'connected' | 'reconnecting' | 'failed';
export type Viewer = Request & { view: ViewQuality; link: LinkState };
export type RoomState = { max: number; requests: Request[]; viewers: Viewer[] };

export type RoomAction =
  | { type: 'request'; id: string; nickname: string }
  | { type: 'admit'; id: string }
  | { type: 'gone'; id: string }
  | { type: 'view'; id: string; view: ViewQuality }
  | { type: 'link'; id: string; link: LinkState }
  | { type: 'sync'; present: RoomMember[] };

export const emptyRoom = (max: number): RoomState => ({ max, requests: [], viewers: [] });

const patch = (state: RoomState, id: string, change: Partial<Viewer>): RoomState => ({
  ...state,
  viewers: state.viewers.map((viewer) => (viewer.id === id ? { ...viewer, ...change } : viewer)),
});

export const reduce = (state: RoomState, action: RoomAction): RoomState => {
  switch (action.type) {
    case 'request':
      if ([...state.requests, ...state.viewers].some(({ id }) => id === action.id)) return state;
      return { ...state, requests: [...state.requests, { id: action.id, nickname: action.nickname }] };
    case 'admit': {
      const request = state.requests.find(({ id }) => id === action.id);
      if (!request || state.viewers.length >= state.max) return state;
      return {
        ...state,
        requests: state.requests.filter(({ id }) => id !== action.id),
        viewers: [...state.viewers, { ...request, view: 'original', link: 'connecting' }],
      };
    }
    case 'gone':
      return { ...state, requests: state.requests.filter(({ id }) => id !== action.id), viewers: state.viewers.filter(({ id }) => id !== action.id) };
    case 'view':
      return patch(state, action.id, { view: action.view });
    case 'link':
      return patch(state, action.id, { link: action.link });
    case 'sync': {
      const present = new Set(action.present.map(({ viewerId }) => viewerId));
      const kept: RoomState = {
        ...state,
        requests: state.requests.filter(({ id }) => present.has(id)),
        viewers: state.viewers.filter(({ id }) => present.has(id)),
      };
      return action.present
        .filter(({ approved }) => !approved)
        .reduce((next, { viewerId, nickname }) => reduce(next, { type: 'request', id: viewerId, nickname }), kept);
    }
  }
};
