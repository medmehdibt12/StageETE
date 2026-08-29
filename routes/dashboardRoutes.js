import express from "express";
import { loggedMiddleware } from "../middlewares/authMiddlewares.js";
import {
  isAdmin,
  isChefDeChoeur,
  isChorister,
  isManager,
  isManagerOrAdminOrChef,
} from "../middlewares/roleMiddlewares.js";
import {
  getAdminDashboard,
  getManagerDashboard,
  getChoristeDashboard,
  getChefDeChoeurDashboard,
  getChoristeActivityNotifications,
  getCandidatureNotifications,
} from "../controllers/dashboardController.js";

const router = express.Router();

router.use(loggedMiddleware);

// Admin dashboard route
router.get("/admin", isAdmin, getAdminDashboard);

// Manager dashboard route
router.get("/manager", isManager, getManagerDashboard);

// ✅ NEW: Notifications de candidatures (manager / admin / chef de chœur)
router.get(
  "/manager/notifications",
  isManagerOrAdminOrChef,
  getCandidatureNotifications,
);

// Choriste dashboard route
router.get("/choriste", isChorister, getChoristeDashboard);

// ✅ NEW: Notifications d'activité choriste (concerts / répétitions / carnet de chant récents)
router.get(
  "/choriste/notifications",
  isChorister,
  getChoristeActivityNotifications,
);

router.get("/chef-de-choeur", isChefDeChoeur, getChefDeChoeurDashboard);

export default router;
