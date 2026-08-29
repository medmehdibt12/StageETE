// controllers/dashboardController.js

import User from "../models/userModel.js";
import Concert from "../models/concertModel.js";
import Repetition from "../models/repetitionModel.js";
import Oeuvre from "../models/oeuvreModel.js";
import Leave from "../models/recordModel.js";

// Helpers pour filtrer date passée / à venir
const isPast = (date) => new Date(date) < new Date();
const isUpcoming = (date) => new Date(date) >= new Date();

export const getAdminDashboard = async (req, res) => {
  try {
    // 1) Requête directe sur Concert
    const concerts = await Concert.find().populate("programme");
    const pastConcerts = concerts.filter((c) => isPast(c.dateHeure));
    const upcomingConcerts = concerts.filter((c) => isUpcoming(c.dateHeure));

    // 2) Requête directe sur User (tous les utilisateurs non verrouillés et non-admins)
    const users = await User.find({
      isLocked: { $ne: true },
      role: { $nin: ["admin"] },
    });
    const countByRole = users.reduce((acc, u) => {
      acc[u.role] = (acc[u.role] || 0) + 1;
      return acc;
    }, {});

    // 3) Choristes verrouillés (éliminations)
    const lockedUsers = await User.find({ isLocked: true });
    const eliminationCount = lockedUsers.length;

    // 4) Requête directe sur Repetition
    const repetitions = await Repetition.find().populate("concert");
    const pastRepetitions = repetitions.filter((r) => isPast(r.date));
    const upcomingRepetitions = repetitions.filter((r) => isUpcoming(r.date));

    // 5) Candidatures en attente (« Pending »)
    const membershipSubmissions = await User.find({
      role: "choriste",
      memberstatus: "Pending",
    });

    // 6) Choristes acceptés
    const acceptedChoristes = await User.find({
      role: "choriste",
      memberstatus: "Accepted",
    });

    // 7) Choristes actifs (hors « Inactif », « En congé », « éliminé »)
    const excludedStatuses = ["Inactif", "En congé", "éliminé"];
    const activeChoristes = await User.find({
      role: "choriste",
      status: { $nin: excludedStatuses },
    });

    return res.json({
      concerts: {
        past: pastConcerts.length,
        upcoming: upcomingConcerts.length,
      },
      usersByRole: countByRole,
      eliminationCount,
      repetitions: {
        past: pastRepetitions.length,
        upcoming: upcomingRepetitions.length,
      },
      membershipSubmissionsCount: membershipSubmissions.length,
      acceptedMembershipsCount: acceptedChoristes.length,
      activeChoristesCount: activeChoristes.length,
    });
  } catch (error) {
    console.error("Admin dashboard error:", error);
    return res
      .status(500)
      .json({ message: "Failed to load admin dashboard data" });
  }
};

export const getManagerDashboard = async (req, res) => {
  try {
    // ✅ SIMPLIFIED: Get only essential leave requests data

    // 1) Count pending leave requests (for manager to review)
    const leaveRequestsCount = await Leave.countDocuments({
      status: "pending",
    });

    // 2) Count all leave requests
    const totalLeaveRequests = await Leave.countDocuments();

    // 3) Count approved leave requests
    const approvedLeaveRequests = await Leave.countDocuments({
      status: "approved",
    });

    // ✅ REMOVED: rejectedLeaveRequests and recentLeaveRequests

    // 4) Get actual pending leave requests with user details for the table
    const pendingLeaveRequestsDetails = await Leave.find({
      status: "pending",
    })
      .populate("user", "firstName lastName email")
      .sort({ createdAt: -1 }) // Most recent first
      .limit(50); // Limit to latest 50 requests

    // 5) Get all leave requests for comprehensive table (optional)
    const allLeaveRequestsDetails = await Leave.find()
      .populate("user", "firstName lastName email")
      .sort({ createdAt: -1 })
      .limit(100); // Limit to latest 100 requests

    // 6) Choristes actifs (existing logic)
    const excludedStatuses = ["Inactif", "En congé", "éliminé"];
    const activeChoristesCount = await User.countDocuments({
      role: "choriste",
      status: { $nin: excludedStatuses },
    });

    return res.json({
      // ✅ SIMPLIFIED: Leave statistics (removed rejected and recent)
      leaveRequestsCount, // Pending requests
      totalLeaveRequests, // All requests
      approvedLeaveRequests, // Approved requests

      // ✅ Leave data for tables
      pendingLeaveRequestsDetails,
      allLeaveRequestsDetails,

      // ✅ Other data
      activeChoristesCount,
    });
  } catch (error) {
    console.error("Manager dashboard error:", error);
    return res
      .status(500)
      .json({ message: "Failed to load manager dashboard data" });
  }
};

export const getChoristeDashboard = async (req, res) => {
  try {
    const userId = req.auth.userId; // Current logged choriste

    // 1) Get all concerts where this choriste participated (was in availableChoristes or finalParticipants)
    const concertsParticipated = await Concert.find({
      $or: [
        { availableChoristes: { $in: [userId] } },
        { finalParticipants: { $in: [userId] } },
      ],
    })
      .populate({
        path: "programme",
        select: "title composers genre year", // Only get needed fields from oeuvre
      })
      .sort({ dateHeure: -1 }); // Most recent first

    // 2) Get all repetitions where this choriste was present
    const repetitionsAttended = await Repetition.find({
      presentChoristes: { $in: [userId] },
    })
      .populate("concert", "title dateHeure location")
      .sort({ date: -1 });

    // 3) Calculate basic statistics (only what client requested)
    const totalConcerts = concertsParticipated.length;
    const totalRepetitions = repetitionsAttended.length;

    // 4) Get all unique œuvres from participated concerts for filtering
    const allOeuvres = [];
    concertsParticipated.forEach((concert) => {
      if (concert.programme && concert.programme.length > 0) {
        concert.programme.forEach((oeuvre) => {
          if (
            oeuvre &&
            !allOeuvres.find((o) => o._id.toString() === oeuvre._id.toString())
          ) {
            allOeuvres.push({
              _id: oeuvre._id,
              title: oeuvre.title,
              composers: oeuvre.composers,
              genre: oeuvre.genre,
            });
          }
        });
      }
    });

    // 5) Get available years for date filtering
    const availableYears = [
      ...new Set(
        concertsParticipated.map((concert) =>
          new Date(concert.dateHeure).getFullYear(),
        ),
      ),
    ].sort((a, b) => b - a);

    return res.json({
      statistics: {
        totalConcerts,
        totalRepetitions,
      },
      concertsParticipated,
      repetitionsAttended,
      availableOeuvres: allOeuvres,
      availableYears,
      currentYear: new Date().getFullYear(),
    });
  } catch (error) {
    console.error("Choriste dashboard error:", error);
    return res
      .status(500)
      .json({ message: "Failed to load choriste dashboard data" });
  }
};

// ✅ NEW: Notifications d'activité pour le choriste (nouveaux concerts / répétitions / mises à jour du carnet)
// Même logique de "fenêtre récente" que le bandeau "Dernières mises à jour" de CurrentConcertOeuvres (< 14 jours).
const ACTIVITY_LOOKBACK_DAYS = 14;
const isRecent = (date) => {
  if (!date) return false;
  const diffDays = (Date.now() - new Date(date).getTime()) / 86400000;
  return diffDays >= 0 && diffDays < ACTIVITY_LOOKBACK_DAYS;
};

export const getChoristeActivityNotifications = async (req, res) => {
  try {
    const userId = req.auth.userId;
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ message: "Utilisateur non trouvé." });
    }
    const userPupitre = user.pupitre || "tutti";

    // 1) Nouveaux concerts à venir, récemment créés
    const upcomingConcerts = await Concert.find({
      dateHeure: { $gte: new Date() },
    })
      .populate("programme")
      .sort({ createdAt: -1 });
    const newConcerts = upcomingConcerts
      .filter((c) => isRecent(c.createdAt))
      .map((c) => ({
        id: c._id,
        type: "new_concert",
        title: c.title,
        date: c.createdAt,
      }));

    // 2) Nouvelles répétitions concernant le pupitre du choriste (ou sans restriction de pupitre)
    const upcomingRepetitions = await Repetition.find({
      date: { $gte: new Date() },
      isCancelled: { $ne: true },
    })
      .populate("concert", "title")
      .sort({ createdAt: -1 });
    const newRepetitions = upcomingRepetitions
      .filter(
        (r) =>
          isRecent(r.createdAt) &&
          (!r.pupitres ||
            r.pupitres.length === 0 ||
            r.pupitres.includes(userPupitre)),
      )
      .map((r) => ({
        id: r._id,
        type: "new_repetition",
        title: r.concert?.title
          ? `Répétition — ${r.concert.title}`
          : "Nouvelle répétition",
        date: r.createdAt,
      }));

    // 3) Œuvres du programme dont le carnet de chant (médias du pupitre / tutti) a été ajouté ou mis à jour récemment
    const carnetUpdates = [];
    upcomingConcerts.forEach((concert) => {
      (concert.programme || []).forEach((oeuvre) => {
        const relevantMedia = (oeuvre.pupitreMedia || []).filter(
          (m) => m.pupitre === userPupitre || m.pupitre === "tutti",
        );
        if (relevantMedia.length === 0) return;
        const isNew = isRecent(oeuvre.createdAt);
        const isUpdated = !isNew && isRecent(oeuvre.updatedAt);
        if (!isNew && !isUpdated) return;
        carnetUpdates.push({
          id: oeuvre._id,
          type: "carnet_update",
          title: oeuvre.title,
          date: isNew ? oeuvre.createdAt : oeuvre.updatedAt,
        });
      });
    });

    const notifications = [
      ...newConcerts,
      ...newRepetitions,
      ...carnetUpdates,
    ].sort((a, b) => new Date(b.date) - new Date(a.date));

    return res.json({
      total: notifications.length,
      counts: {
        newConcerts: newConcerts.length,
        newRepetitions: newRepetitions.length,
        carnetUpdates: carnetUpdates.length,
      },
      notifications,
    });
  } catch (error) {
    console.error("Erreur notifications d'activité choriste:", error);
    return res.status(500).json({ message: "Erreur serveur." });
  }
};

// ✅ NEW: Notifications d'activité pour le manager/admin/chef (candidatures à traiter)
// Utilisé par CandidatureNotificationBell — mêmes catégories que le composant front :
// new_candidature (à programmer), reschedule_request (reprogrammations), pending_decision (décisions à prendre)
export const getCandidatureNotifications = async (req, res) => {
  try {
    // 1) Nouvelles candidatures en attente de programmation d'audition
    const newCandidatesRaw = await User.find({
      role: "candidate",
      memberstatus: "Pending",
    })
      .select("firstName lastName createdAt")
      .sort({ createdAt: -1 });

    // 2) Demandes de reprogrammation d'audition
    const rescheduleRaw = await User.find({
      role: "candidate",
      convocationStatus: { $in: ["RescheduleRequested", "RescheduledSameDay"] },
    })
      .select("firstName lastName convocationResponseDate createdAt")
      .sort({ convocationResponseDate: -1 });

    // 3) Auditions passées, décision (accepter/refuser) toujours en attente
    const pendingDecisionRaw = await User.find({
      role: "candidate",
      memberstatus: "TestScheduled",
      isAuditioned: true,
    })
      .select("firstName lastName auditionnedAt createdAt")
      .sort({ auditionnedAt: -1 });

    const newCandidatures = newCandidatesRaw.map((u) => ({
      id: u._id,
      type: "new_candidature",
      firstName: u.firstName,
      lastName: u.lastName,
      date: u.createdAt,
    }));

    const rescheduleRequests = rescheduleRaw.map((u) => ({
      id: u._id,
      type: "reschedule_request",
      firstName: u.firstName,
      lastName: u.lastName,
      date: u.convocationResponseDate || u.createdAt,
    }));

    const pendingDecisions = pendingDecisionRaw.map((u) => ({
      id: u._id,
      type: "pending_decision",
      firstName: u.firstName,
      lastName: u.lastName,
      date: u.auditionnedAt || u.createdAt,
    }));

    const notifications = [
      ...newCandidatures,
      ...rescheduleRequests,
      ...pendingDecisions,
    ].sort((a, b) => new Date(b.date) - new Date(a.date));

    return res.json({
      total: notifications.length,
      counts: {
        newCandidatures: newCandidatures.length,
        rescheduleRequests: rescheduleRequests.length,
        pendingDecisions: pendingDecisions.length,
      },
      notifications,
    });
  } catch (error) {
    console.error("Erreur notifications candidatures:", error);
    return res.status(500).json({ message: "Erreur serveur." });
  }
};

export const getChefDeChoeurDashboard = async (req, res) => {
  try {
    // 1) Requête directe sur Concert
    const concerts = await Concert.find().populate("programme");
    const pastConcerts = concerts.filter((c) => isPast(c.dateHeure));
    const upcomingConcerts = concerts.filter((c) => isUpcoming(c.dateHeure));

    // 2) Requête directe sur User (tous les utilisateurs non verrouillés et non-admins)
    const users = await User.find({
      isLocked: { $ne: true },
      role: { $nin: ["admin"] },
    });
    const countByRole = users.reduce((acc, u) => {
      acc[u.role] = (acc[u.role] || 0) + 1;
      return acc;
    }, {});

    // 3) Choristes verrouillés (éliminations)
    const lockedUsers = await User.find({ isLocked: true });
    const eliminationCount = lockedUsers.length;

    // 4) Requête directe sur Repetition
    const repetitions = await Repetition.find().populate("concert");
    const pastRepetitions = repetitions.filter((r) => isPast(r.date));
    const upcomingRepetitions = repetitions.filter((r) => isUpcoming(r.date));

    // 5) Candidatures en attente (« Pending »)
    const membershipSubmissions = await User.find({
      role: "choriste",
      memberstatus: "Pending",
    });

    // 6) Choristes acceptés
    const acceptedChoristes = await User.find({
      role: "choriste",
      memberstatus: "Accepted",
    });

    // 7) Choristes actifs (hors « Inactif », « En congé », « éliminé »)
    const excludedStatuses = ["Inactif", "En congé", "éliminé"];
    const activeChoristes = await User.find({
      role: "choriste",
      status: { $nin: excludedStatuses },
    });

    return res.json({
      concerts: {
        past: pastConcerts.length,
        upcoming: upcomingConcerts.length,
      },
      usersByRole: countByRole,
      eliminationCount,
      repetitions: {
        past: pastRepetitions.length,
        upcoming: upcomingRepetitions.length,
      },
      membershipSubmissionsCount: membershipSubmissions.length,
      acceptedMembershipsCount: acceptedChoristes.length,
      activeChoristesCount: activeChoristes.length,
    });
  } catch (error) {
    console.error("Chef de Chœur dashboard error:", error);
    return res
      .status(500)
      .json({ message: "Failed to load Chef de Chœur dashboard data" });
  }
};
