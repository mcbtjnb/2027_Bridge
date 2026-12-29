export const assetUrl = (path) => `${import.meta.env.BASE_URL}assets/${path}`;

export const WORLD = {
  cameraPosition: [0, 4, 23],
  cameraTarget: [0, 1.14, -65],
  groundY: 0,
  railingZ: -11,
  kioskPosition: [-6.8, 0, -6],
  mailboxPosition: [-2.8, 0, -4.8],
  benchPosition: [2.2, 0, -3],
  roundaboutPosition: [6.4, 0, 7.6],
};

export const PALETTE = {
  night: 0x071321,
  fog: 0x0a1829,
  snow: 0xb8c8d6,
  iceBlue: 0x9bc7e8,
  steel: 0x253442,
  warm: 0xffd6a0,
};

export const createModuleResult = (group, extras = {}) => ({
  group,
  update: () => {},
  interactives: [],
  ...extras,
});
