import { readViewer } from "@lib/server/viewer.ts";
import { BankData } from "../+types.ts";

export const onRequestGet: PagesFunction<Env, string, BankData> = async ({
  request,
  next,
  data,
  env,
}) => {
  if (request.headers.get("Accept") !== "application/json") return next();

  const viewer = await readViewer(env.DB, data.token.userId);
  return viewer
    ? Response.json(viewer)
    : Response.json({ message: "User not found" }, { status: 404 });
};
