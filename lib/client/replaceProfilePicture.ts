import DOMReadyPromise from "@md/dom-ready-promise";
import { toGravatarUrl } from "../common/gravatar.ts";
import { subscribe } from "./bankStore.ts";

/** Shows the viewer's avatar in every `[data-type="profile-picture"]` */
export const replaceProfilePicture = async () => {
  await DOMReadyPromise;

  subscribe(({ viewer }) => {
    const gravatarUrl = toGravatarUrl(viewer.gravatarId);
    document.querySelectorAll<HTMLImageElement>(
      '[data-type="profile-picture"]',
    ).forEach((img) => {
      if (img.src !== gravatarUrl) img.src = gravatarUrl;
    });
  });
};
