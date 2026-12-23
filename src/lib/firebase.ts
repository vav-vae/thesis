import { getFirestore } from "firebase/firestore";
import { auth } from "./firebase-auth";

export { auth };
export const db = getFirestore(auth.app);
