import User from "../../models/userModel.js";
import AuditionSlot from "../../models/auditionSlotModel.js";
import AuditionParams from "../../models/auditionParamsModel.js"; // ← IMPORT OBLIGATOIRE À AJOUTER
import { sendNotification } from "../../tools/mail/mailNotif.js";
import {
  createTimeUpdateEmailTemplate,
  createRescheduleRejectionEmailTemplate,
  createRescheduleAcceptedWaitlistEmailTemplate,
  createRescheduleRequestDeniedEmailTemplate,
} from "../../tools/mail/notifTemplate.js";

// 🎯 UTILITY: Calculate end time (helper for admin functions)
const calculateEndTime = (startTime) => {
  try {
    const [hour, minute] = startTime.split(":").map(Number);
    let endHour = hour + 1; // 1-hour slots
    if (endHour >= 24) {
      endHour = endHour % 24;
    }
    return `${endHour.toString().padStart(2, "0")}:${minute.toString().padStart(2, "0")}`;
  } catch (error) {
    console.error("❌ Error calculating end time:", error);
    return startTime;
  }
};

// GET: Get all candidates with different types of reschedule statuses
export const getAllRescheduleRequests = async (req, res) => {
  try {
    // Demandes "jour différent"
    const differentDayRequests = await User.find({
      convocationStatus: "RescheduleRequested",
    }).select(
      "firstName lastName email convocationResponseDate memberstatus " +
        "rescheduleReason previousSlotDate previousSlotStartTime previousSlotEndTime",
    );

    // Demandes "même jour, autre heure"
    const sameDayRequests = await User.find({
      convocationStatus: "RescheduledSameDay",
    }).select(
      "firstName lastName email requestedNewTime requestedNewEndTime convocationResponseDate " +
        "rescheduleReason previousSlotDate previousSlotStartTime previousSlotEndTime",
    );

    // ✅ On utilise désormais previousSlotDate/StartTime/EndTime (archivés au moment de la demande)
    //    au lieu de AuditionSlot.findOne(), qui renvoyait toujours null car le slot est déjà supprimé.
    const buildPreviousSlot = (candidate) =>
      candidate.previousSlotDate
        ? {
            date: candidate.previousSlotDate,
            startTime: candidate.previousSlotStartTime,
            endTime: candidate.previousSlotEndTime,
          }
        : null;

    const sameDayWithSlots = sameDayRequests.map((candidate) => ({
      candidateId: candidate._id,
      candidate: {
        firstName: candidate.firstName,
        lastName: candidate.lastName,
        email: candidate.email,
      },
      currentSlot: buildPreviousSlot(candidate),
      requestedTime: candidate.requestedNewTime,
      requestedEndTime:
        candidate.requestedNewEndTime ||
        calculateEndTime(candidate.requestedNewTime),
      requestDate: candidate.convocationResponseDate,
      rescheduleReason: candidate.rescheduleReason || null,
    }));

    const differentDayWithSlots = differentDayRequests.map((req) => ({
      candidateId: req._id,
      candidate: {
        firstName: req.firstName,
        lastName: req.lastName,
        email: req.email,
      },
      currentSlot: buildPreviousSlot(req),
      requestDate: req.convocationResponseDate,
      currentStatus: req.memberstatus,
      rescheduleReason: req.rescheduleReason || null,
    }));

    return res.status(200).json({
      differentDayRequests: differentDayWithSlots,
      sameDayRequests: sameDayWithSlots,
      totalCount: differentDayWithSlots.length + sameDayWithSlots.length,
      message: `${differentDayWithSlots.length + sameDayWithSlots.length} demandes de reprogrammation trouvées.`,
    });
  } catch (error) {
    console.error("❌ Error fetching all reschedule requests:", error);
    return res.status(500).json({ message: "Erreur serveur." });
  }
};

// GET: Get reschedule statistics for admin dashboard
export const getRescheduleStatistics = async (req, res) => {
  try {
    const stats = await Promise.all([
      User.countDocuments({ convocationStatus: "Sent" }),
      User.countDocuments({ convocationStatus: "Confirmed" }),
      User.countDocuments({ convocationStatus: "RescheduleRequested" }),
      User.countDocuments({ convocationStatus: "RescheduledSameDay" }),
      User.countDocuments({ convocationStatus: "Declined" }),
    ]);

    return res.status(200).json({
      pending: stats[0],
      confirmed: stats[1],
      differentDayReschedule: stats[2],
      sameDayReschedule: stats[3],
      declined: stats[4],
      total: stats.reduce((a, b) => a + b, 0),
    });
  } catch (error) {
    console.error("❌ Error fetching reschedule statistics:", error);
    return res.status(500).json({ message: "Erreur serveur." });
  }
};

// 🎯 MOVED FROM CONVOCATION CONTROLLER: GET all same-day reschedule requests for admin
export const getSameDayRescheduleRequests = async (req, res) => {
  try {
    const candidates = await User.find({
      convocationStatus: "RescheduledSameDay",
    }).select(
      "firstName lastName email requestedNewTime requestedNewEndTime convocationResponseDate",
    );

    // Get their current audition slots
    const requestsWithSlots = [];
    for (const candidate of candidates) {
      const currentSlot = await AuditionSlot.findOne({
        candidate: candidate._id,
      });
      requestsWithSlots.push({
        candidateId: candidate._id,
        candidate: {
          firstName: candidate.firstName,
          lastName: candidate.lastName,
          email: candidate.email,
        },
        currentSlot: currentSlot
          ? {
              date: currentSlot.date,
              startTime: currentSlot.startTime,
              endTime: currentSlot.endTime,
            }
          : null,
        requestedTime: candidate.requestedNewTime,
        requestedEndTime:
          candidate.requestedNewEndTime ||
          calculateEndTime(candidate.requestedNewTime),
        requestDate: candidate.convocationResponseDate,
      });
    }

    return res.status(200).json({
      requests: requestsWithSlots,
      count: requestsWithSlots.length,
      message: `${requestsWithSlots.length} demandes de reprogrammation trouvées.`,
    });
  } catch (error) {
    console.error("❌ Error fetching same-day reschedule requests:", error);
    return res.status(500).json({ message: "Erreur serveur." });
  }
};

// Updated approveSameDayReschedule function
export const approveSameDayReschedule = async (req, res) => {
  try {
    const { candidateId } = req.params;

    const candidate = await User.findById(candidateId);
    if (!candidate || candidate.convocationStatus !== "RescheduledSameDay") {
      return res
        .status(404)
        .json({ message: "Demande introuvable ou déjà traitée." });
    }

    // ✅ Le créneau original a déjà été supprimé à la demande.
    //    On utilise la date archivée (previousSlotDate) — c'est le même jour, juste une autre heure.
    if (!candidate.previousSlotDate) {
      return res.status(400).json({
        message:
          "Date d'origine introuvable pour ce candidat. Utilisez la programmation manuelle à la place.",
      });
    }

    const slotDate = candidate.previousSlotDate;
    const newStartTime = candidate.requestedNewTime;
    const newEndTime =
      candidate.requestedNewEndTime || calculateEndTime(newStartTime);

    const auditionParams = await AuditionParams.findOne({
      startDate: { $lte: slotDate },
      endDate: { $gte: slotDate },
    });
    if (!auditionParams) {
      return res
        .status(404)
        .json({ message: "Aucun planning ne correspond à cette date." });
    }

    const occupiedCount = await AuditionSlot.countDocuments({
      date: slotDate,
      startTime: newStartTime,
    });
    if (occupiedCount >= (auditionParams.candidateCount || 1)) {
      return res.status(409).json({
        message: `Le créneau ${newStartTime} est complet (${occupiedCount}/${auditionParams.candidateCount}).`,
        conflict: true,
      });
    }

    const newSlot = await AuditionSlot.create({
      candidate: candidateId,
      paramId: auditionParams._id,
      date: slotDate,
      startTime: newStartTime,
      endTime: newEndTime,
      status: "Scheduled",
    });

    await User.findByIdAndUpdate(candidateId, {
      convocationStatus: "Confirmed",
      requestedNewTime: null,
      requestedNewEndTime: null,
      memberstatus: "TestScheduled",
      previousSlotDate: null,
      previousSlotStartTime: null,
      previousSlotEndTime: null,
    });

    try {
      const emailTemplate = createTimeUpdateEmailTemplate({
        firstName: candidate.firstName,
        lastName: candidate.lastName,
        candidateId: candidate._id,
        newDate: newSlot.date,
        newStartTime: newSlot.startTime,
        newEndTime: newSlot.endTime,
        debutPause: null,
        finPause: null,
      });
      await sendNotification({
        email: candidate.email,
        subject: emailTemplate.subject,
        htmlContent: emailTemplate.htmlContent,
      });
    } catch (emailError) {
      console.error("Error sending time update email:", emailError);
    }

    return res
      .status(200)
      .json({ message: "Reprogrammation approuvée.", slot: newSlot });
  } catch (error) {
    console.error("Error approving same-day reschedule:", error);
    return res.status(500).json({ message: "Erreur serveur." });
  }
};
// Updated rejectSameDayReschedule function
export const rejectSameDayReschedule = async (req, res) => {
  try {
    const { candidateId } = req.params;
    const { reason } = req.body;

    const candidate = await User.findById(candidateId);
    if (!candidate || candidate.convocationStatus !== "RescheduledSameDay") {
      return res
        .status(404)
        .json({ message: "Demande introuvable ou déjà traitée." });
    }

    // 🎯 RESET TO PENDING STATUS (back to waiting list)
    // ⚠️ On NE remet PAS convocationStatus: "RescheduleRequested" — ce statut est
    // réservé aux demandes de "changement de jour" et faisait réapparaître ce
    // candidat dans "Demandes de reprogrammation" étiqueté à tort "Changement de
    // jour", alors qu'il avait demandé un changement de créneau (même jour).
    // On utilise un statut dédié "RescheduledSameDayRejected" pour qu'il reste
    // visible/assignable par le manager (bouton "Programmer manuellement") sans
    // être confondu avec une demande de jour différent — dès qu'un créneau se
    // libère ce jour-là (ou un autre), le manager peut l'y replacer directement.
    await User.findByIdAndUpdate(candidateId, {
      convocationStatus: "RescheduledSameDayRejected",
      requestedNewTime: null,
      requestedNewEndTime: null,
      memberstatus: "Pending",
      convocationDeadline: null,
    });

    // 🎯 REMOVE CURRENT AUDITION SLOT (back to waiting list)
    await AuditionSlot.deleteOne({ candidate: candidateId });

    // 🎯 SEND REJECTION EMAIL
    try {
      const emailTemplate = createRescheduleRejectionEmailTemplate({
        firstName: candidate.firstName,
        lastName: candidate.lastName,
        reason: reason || "Créneau non disponible",
        // ✅ NEW: permet au mail d'inclure le lien "Gérer ma convocation" —
        // le candidat n'est pas bloqué et peut consulter/agir à nouveau.
        candidateId: candidate._id,
      });

      await sendNotification({
        email: candidate.email,
        subject: emailTemplate.subject,
        htmlContent: emailTemplate.htmlContent,
        attachments: emailTemplate.attachments,
      });
    } catch (emailError) {
      console.error("❌ Error sending rejection email:", emailError);
      // Don't fail the whole operation if email fails
    }

    return res.status(200).json({
      message: `Demande rejetée pour ${candidate.firstName} ${candidate.lastName}. Le candidat est maintenant en liste d'attente pour un nouveau jour.`,
      rejected: true,
      candidate: {
        firstName: candidate.firstName,
        lastName: candidate.lastName,
        email: candidate.email,
      },
      reason: reason || "Créneau non disponible",
    });
  } catch (error) {
    console.error("❌ Error rejecting same-day reschedule:", error);
    return res.status(500).json({ message: "Erreur serveur." });
  }
};

// ✅ Accepter une demande "jour différent" : le candidat reste en liste d'attente,
// on nettoie juste le statut pour qu'il ne traîne plus indéfiniment dans cette file.
export const acceptDifferentDayReschedule = async (req, res) => {
  try {
    const { candidateId } = req.params;
    const candidate = await User.findById(candidateId);
    if (!candidate || candidate.convocationStatus !== "RescheduleRequested") {
      return res
        .status(404)
        .json({ message: "Demande introuvable ou déjà traitée." });
    }

    await User.findByIdAndUpdate(candidateId, {
      convocationStatus: null,
      memberstatus: "Pending",
      convocationDeadline: null,
    });

    try {
      const emailTemplate = createRescheduleAcceptedWaitlistEmailTemplate({
        firstName: candidate.firstName,
        lastName: candidate.lastName,
      });
      await sendNotification({
        email: candidate.email,
        subject: emailTemplate.subject,
        htmlContent: emailTemplate.htmlContent,
        attachments: emailTemplate.attachments,
      });
    } catch (emailError) {
      console.error("Error sending acceptance email:", emailError);
    }

    return res.status(200).json({
      message: "Demande acceptée, le candidat reste en liste d'attente.",
    });
  } catch (error) {
    console.error("Error accepting different-day reschedule:", error);
    return res.status(500).json({ message: "Erreur serveur." });
  }
};

// ✅ Refuser une demande "jour différent" : ne supprime PAS le candidat,
// il repasse simplement en liste d'attente normale — symétrique à rejectSameDayReschedule.
export const rejectDifferentDayReschedule = async (req, res) => {
  try {
    const { candidateId } = req.params;
    const { reason } = req.body;
    const candidate = await User.findById(candidateId);
    if (!candidate || candidate.convocationStatus !== "RescheduleRequested") {
      return res
        .status(404)
        .json({ message: "Demande introuvable ou déjà traitée." });
    }

    // 🎯 On ne renvoie PAS directement le candidat en liste d'attente : on lui demande
    // d'abord, par mail, s'il préfère rester sur son jour/créneau d'origine plutôt que
    // d'attendre un nouveau jour. On garde previousSlotDate/StartTime/EndTime (déjà
    // archivés à la demande) pour pouvoir le réinscrire sur ce créneau s'il répond "oui".
    await User.findByIdAndUpdate(candidateId, {
      convocationStatus: "DifferentDayDeniedAwaitingConfirm",
      memberstatus: "Pending",
      convocationDeadline: null,
    });

    try {
      const emailTemplate = createRescheduleRequestDeniedEmailTemplate({
        firstName: candidate.firstName,
        lastName: candidate.lastName,
        reason: reason || "Aucune date compatible pour le moment",
        previousSlotDate: candidate.previousSlotDate,
        previousSlotStartTime: candidate.previousSlotStartTime,
        previousSlotEndTime: candidate.previousSlotEndTime,
        candidateId: candidate._id,
      });
      await sendNotification({
        email: candidate.email,
        subject: emailTemplate.subject,
        htmlContent: emailTemplate.htmlContent,
        attachments: emailTemplate.attachments,
      });
    } catch (emailError) {
      console.error("Error sending rejection email:", emailError);
    }

    return res.status(200).json({
      message: `Demande refusée pour ${candidate.firstName} ${candidate.lastName}. Un mail lui a été envoyé pour savoir s'il souhaite rester sur son jour d'origine.`,
    });
  } catch (error) {
    console.error("Error rejecting different-day reschedule:", error);
    return res.status(500).json({ message: "Erreur serveur." });
  }
};
