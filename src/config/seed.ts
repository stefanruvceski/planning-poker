/** A fresh avatar seed. Kept apart from avatars.ts so that login, which only needs
 *  this, doesn't load the avatar generator. */
export const randomSeed = () => Math.random().toString(36).slice(2, 10);
