import { doc, getDoc, onSnapshot } from "firebase/firestore";
import { db } from "./firebase";

export const accountDocument = (uid: string) => doc(db, "users", uid);
export { getDoc, onSnapshot };
