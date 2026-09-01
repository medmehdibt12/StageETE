// controllers/convocationController.js
import User from "../models/userModel.js";
import AuditionSlot from "../models/auditionSlotModel.js";
import AuditionParams from "../models/auditionParamsModel.js";
import { sendNotification } from "../tools/mail/mailNotif.js";
import { createReminderEmailTemplate } from "../tools/mail/notifTemplate.js";

// Helper function: Complete candidate deletion
const handleConvocationDecline = async (candidateId) => {
  try {
    // Delete from all related collections
    await Promise.all([
      AuditionSlot.deleteMany({ candidate: candidateId }),
      User.findByIdAndDelete(candidateId),
      // Add other collections if needed (applications, documents, etc.)
    ]);
  } catch (error) {
    console.error("❌ Error deleting candidate:", error);
    throw error;
  }
};

// GET: Display convocation response page
export const getConvocationResponse = async (req, res) => {
  try {
    const { candidateId } = req.params;

    const candidate = await User.findById(candidateId);
    if (!candidate || candidate.role !== "candidate") {
      return res.status(404).json({ message: "Candidat introuvable." });
    }

    // Get audition slot
    const auditionSlot = await AuditionSlot.findOne({ candidate: candidateId });

    // Check closing date using slot's paramId or fallback to latest
    let auditionParams = null;
    if (auditionSlot && auditionSlot.paramId) {
      auditionParams = await AuditionParams.findById(auditionSlot.paramId);
    } else {
      auditionParams = await AuditionParams.findOne().sort({ createdAt: -1 });
    }

    if (
      auditionParams &&
      auditionParams.closingDate &&
      new Date() > new Date(auditionParams.closingDate)
    ) {
      // If the candidate HAS NOT responded yet, they are truly expired
      if (candidate.convocationStatus === "Sent") {
        return res.status(200).json({
          message:
            "La date de clôture des auditions est dépassée. Vous ne pouvez plus répondre.",
          status: "expired",
          closingDate: auditionParams.closingDate,
        });
      }

      // If they ALREADY responded, let them see their status but mark as closed
      res.locals.isClosed = true;
      res.locals.closingDate = auditionParams.closingDate;
    }

    // 🎯 HANDLE ALL CONVOCATION STATUSES
    let responseData = {
      isClosed: res.locals.isClosed || false,
      closingDate: res.locals.closingDate || null,
    };

    switch (candidate.convocationStatus) {
      case "Sent":
        responseData = {
          ...responseData,
          status: "pending_response",
          candidate: {
            firstName: candidate.firstName,
            lastName: candidate.lastName,
            email: candidate.email,
          },
          auditionSlot: auditionSlot
            ? {
                date: auditionSlot.date,
                startTime: auditionSlot.startTime,
                endTime: auditionSlot.endTime,
              }
            : null,
          message: "Veuillez confirmer votre présence.",
        };
        break;

      case "Confirmed":
        responseData = {
          ...responseData,
          status: "confirmed",
          candidate: {
            firstName: candidate.firstName,
            lastName: candidate.lastName,
            email: candidate.email,
          },
          auditionSlot: auditionSlot
            ? {
                date: auditionSlot.date,
                startTime: auditionSlot.startTime,
                endTime: auditionSlot.endTime,
              }
            : null,
          message: "Votre présence a été confirmée avec succès!",
        };
        break;

      case "Declined":
        responseData = {
          ...responseData,
          status: "declined",
          candidate: {
            firstName: candidate.firstName,
            lastName: candidate.lastName,
            email: candidate.email,
          },
          auditionSlot: null,
          message: "Votre candidature a été déclinée et supprimée du système.",
        };
        break;

      case "RescheduleRequested":
        responseData = {
          ...responseData,
          status: "rescheduled_different_day",
          candidate: {
            firstName: candidate.firstName,
            lastName: candidate.lastName,
            email: candidate.email,
          },
          auditionSlot: null,
          message:
            "Votre demande de changement de jour a été enregistrée. Nous vous contacterons bientôt avec un nouveau créneau.",
        };
        break;

      case "RescheduledSameDay":
        responseData = {
          ...responseData,
          status: "rescheduled_same_day_pending",
          candidate: {
            firstName: candidate.firstName,
            lastName: candidate.lastName,
            email: candidate.email,
          },
          auditionSlot: auditionSlot
            ? {
                date: auditionSlot.date,
                startTime: auditionSlot.startTime,
                endTime: auditionSlot.endTime,
              }
            : null,
          requestedNewTime: candidate.requestedNewTime,
          message:
            "Votre demande de nouveau créneau est en cours de traitement. Vous serez contacté bientôt.",
        };
        break;

      case "DifferentDayDeniedAwaitingConfirm":
        responseData = {
          ...responseData,
          status: "day_change_denied_awaiting_confirm",
          candidate: {
            firstName: candidate.firstName,
            lastName: candidate.lastName,
            email: candidate.email,
          },
          previousSlot: candidate.previousSlotDate
            ? {
                date: candidate.previousSlotDate,
                startTime: candidate.previousSlotStartTime,
                endTime: candidate.previousSlotEndTime,
              }
            : null,
          message:
            "Votre demande de changement de jour n'a pas pu être satisfaite. Souhaitez-vous rester sur votre créneau d'origine ?",
        };
        break;

      case "Expired":
        responseData = {
          ...responseData,
          status: "expired_moved_pending",
          candidate: {
            firstName: candidate.firstName,
            lastName: candidate.lastName,
            email: candidate.email,
          },
          auditionSlot: null,
          message:
            "Votre convocation a expiré et vous avez été remis en liste d'attente pour une prochaine session.",
        };
        break;

      // ✅ NEW: candidat dont la demande de reprogrammation a été traitée
      // (accept ou reject "jour différent" mettent volontairement convocationStatus
      // à null — sinon il réapparaîtrait dans la liste des demandes du manager,
      // qui filtre exactement sur convocationStatus: "RescheduleRequested").
      // Sans ce cas, le lien "Gérer ma convocation" du mail de refus tombait sur
      // l'erreur "Statut de convocation invalide" ci-dessous : le candidat se
      // retrouvait bloqué sans aucune page à consulter.
      // ✅ NEW: demande "même jour, autre heure" refusée par le manager — le
      // candidat repasse en liste d'attente mais garde un statut dédié (voir
      // rejectSameDayReschedule) pour rester visible/assignable côté manager.
      case "RescheduledSameDayRejected":
      case null:
      case undefined:
        if (candidate.memberstatus === "Pending") {
          responseData = {
            ...responseData,
            status: "waitlisted",
            candidate: {
              firstName: candidate.firstName,
              lastName: candidate.lastName,
              email: candidate.email,
            },
            auditionSlot: null,
            message:
              "Votre candidature reste active et vous êtes en liste d'attente. Nous vous contacterons dès qu'un nouveau créneau sera disponible.",
          };
          break;
        }
        return res.status(400).json({
          status: "error",
          message: "Statut de candidature invalide pour cette action.",
        });

      default:
        return res.status(400).json({
          status: "error",
          message: "Statut de convocation invalide.",
        });
    }

    return res.status(200).json(responseData);
  } catch (error) {
    console.error("Error fetching convocation response:", error);
    return res.status(500).json({ message: "Erreur serveur." });
  }
};

// POST: Handle convocation response
export const handleConvocationResponse = async (req, res) => {
  try {
    const { candidateId } = req.params;
    const { action, reason, rescheduleType, newStartTime } = req.body;

    const candidate = await User.findById(candidateId);
    if (!candidate || candidate.role !== "candidate") {
      return res.status(404).json({ message: "Candidat introuvable." });
    }

    // Get audition slot
    const auditionSlot = await AuditionSlot.findOne({ candidate: candidateId });

    // Check closing date using slot's paramId or fallback to latest
    let auditionParams = null;
    if (auditionSlot && auditionSlot.paramId) {
      auditionParams = await AuditionParams.findById(auditionSlot.paramId);
    } else {
      auditionParams = await AuditionParams.findOne().sort({ createdAt: -1 });
    }

    if (
      auditionParams &&
      auditionParams.closingDate &&
      new Date() > new Date(auditionParams.closingDate)
    ) {
      return res.status(403).json({
        message:
          "La date de clôture des auditions est dépassée. L'action est impossible.",
        status: "expired",
      });
    }

    // 🎯 PREVENT double actions (only if trying to take a NEW action)
    if (
      [
        "Confirmed",
        "Declined",
        "RescheduleRequested",
        "RescheduledSameDay",
        "RescheduledSameDayRejected",
        "Expired",
      ].includes(candidate.convocationStatus)
    ) {
      return res.status(400).json({
        message:
          "Vous avez déjà répondu à cette convocation. Actualisez la page pour voir votre statut actuel.",
        alreadyResponded: true,
      });
    }

    // ✅ NEW: un candidat en liste d'attente (convocationStatus vide, après un refus
    // de reprogrammation par ex.) n'a plus de créneau sur lequel agir. On bloque
    // toute action ici plutôt que de laisser un des cas ci-dessous planter
    // (ex: reschedule "same_day" sur un candidat qui n'a pas de convocation en cours).
    if (
      (!candidate.convocationStatus ||
        candidate.convocationStatus === "RescheduledSameDayRejected") &&
      candidate.memberstatus === "Pending"
    ) {
      return res.status(400).json({
        message:
          "Vous êtes actuellement en liste d'attente, aucune action n'est possible pour le moment. Nous vous recontacterons dès qu'un nouveau créneau sera proposé.",
        alreadyResponded: true,
      });
    }

    const responseDate = new Date();

    // ✅ NEW: candidat dont la demande "jour différent" a été refusée et à qui on a
    // demandé, par mail, s'il préfère finalement rester sur son créneau d'origine.
    if (candidate.convocationStatus === "DifferentDayDeniedAwaitingConfirm") {
      if (action === "confirm_stay_original_day") {
        if (!candidate.previousSlotDate || !candidate.previousSlotStartTime) {
          return res.status(400).json({
            message:
              "Impossible de retrouver votre créneau d'origine. Vous restez en liste d'attente.",
          });
        }

        const slotDate = candidate.previousSlotDate;
        const slotStartTime = candidate.previousSlotStartTime;
        const slotEndTime =
          candidate.previousSlotEndTime || calculateEndTime(slotStartTime);

        const auditionParams = await AuditionParams.findOne({
          startDate: { $lte: slotDate },
          endDate: { $gte: slotDate },
        });

        const occupiedCount = await AuditionSlot.countDocuments({
          date: slotDate,
          startTime: slotStartTime,
        });

        if (
          !auditionParams ||
          occupiedCount >= (auditionParams.candidateCount || 1)
        ) {
          // Le créneau d'origine a été repris entre-temps : retour liste d'attente normale.
          await User.findByIdAndUpdate(candidateId, {
            convocationStatus: null,
            memberstatus: "Pending",
            rescheduleReason: null,
            previousSlotDate: null,
            previousSlotStartTime: null,
            previousSlotEndTime: null,
          });
          return res.status(409).json({
            message:
              "Ce créneau n'est malheureusement plus disponible. Vous restez en liste d'attente pour un nouveau créneau.",
            status: "waitlisted",
          });
        }

        await AuditionSlot.create({
          candidate: candidateId,
          paramId: auditionParams._id,
          date: slotDate,
          startTime: slotStartTime,
          endTime: slotEndTime,
          status: "Scheduled",
        });

        await User.findByIdAndUpdate(candidateId, {
          convocationStatus: "Confirmed",
          convocationResponseDate: responseDate,
          memberstatus: "TestScheduled",
          rescheduleReason: null,
          previousSlotDate: null,
          previousSlotStartTime: null,
          previousSlotEndTime: null,
        });

        return res.status(200).json({
          message: "Votre présence a été confirmée sur votre créneau d'origine !",
          status: "confirmed",
        });
      }

      if (action === "decline_stay_original_day") {
        await User.findByIdAndUpdate(candidateId, {
          convocationStatus: null,
          convocationResponseDate: responseDate,
          memberstatus: "Pending",
          rescheduleReason: null,
          previousSlotDate: null,
          previousSlotStartTime: null,
          previousSlotEndTime: null,
        });

        return res.status(200).json({
          message:
            "Votre candidature reste active. Vous êtes en liste d'attente pour un nouveau jour.",
          status: "waitlisted",
        });
      }

      return res.status(400).json({
        message:
          "Merci de préciser si vous souhaitez rester sur votre créneau d'origine ou non.",
      });
    }

    switch (action) {
      case "confirm":
        await User.findByIdAndUpdate(candidateId, {
          convocationStatus: "Confirmed",
          convocationResponseDate: responseDate,
          memberstatus: "TestScheduled",
          requestedNewTime: null,
        });

        return res.status(200).json({
          message: "Votre présence a été confirmée avec succès!",
          status: "confirmed",
        });

      case "decline":
        // Update status to declined first
        await User.findByIdAndUpdate(candidateId, {
          convocationStatus: "Declined",
          convocationResponseDate: responseDate,
          memberstatus: "Rejected",
          requestedNewTime: null,
        });

        // Remove audition slot
        await AuditionSlot.deleteOne({ candidate: candidateId });

        // Complete deletion process
        await handleConvocationDecline(candidateId);

        return res.status(200).json({
          message: "Votre candidature a été déclinée et supprimée du système.",
          status: "declined",
        });

      case "reschedule":
        if (!rescheduleType) {
          return res
            .status(400)
            .json({ message: "Type de reprogrammation requis." });
        }

        if (rescheduleType === "different_day") {
          // ✅ On récupère le créneau AVANT de le supprimer, pour garder une trace
          const previousSlot = await AuditionSlot.findOne({
            candidate: candidateId,
          });

          candidate.memberstatus = "Pending";
          candidate.convocationStatus = "RescheduleRequested";
          candidate.testDate = null;
          candidate.rescheduleReason = reason || null;
          candidate.convocationResponseDate = responseDate;

          // ✅ On archive l'ancien créneau sur le candidat lui-même
          candidate.previousSlotDate = previousSlot?.date || null;
          candidate.previousSlotStartTime = previousSlot?.startTime || null;
          candidate.previousSlotEndTime = previousSlot?.endTime || null;

          await candidate.save();

          await AuditionSlot.deleteOne({ candidate: candidateId });

          return res.status(200).json({
            message:
              "Votre demande de reprogrammation a été enregistrée. Vous retournez en liste d'attente pour une prochaine session.",
            status: "rescheduled_different_day",
          });
        } else if (rescheduleType === "same_day") {
          if (!newStartTime) {
            return res
              .status(400)
              .json({ message: "Heure de début requise pour le même jour." });
          }

          const timeRegex = /^([0-1]?[0-9]|2[0-3]):00$/;
          if (!timeRegex.test(newStartTime)) {
            return res.status(400).json({
              message: "Format d'heure invalide. Utilisez le format HH:00.",
            });
          }

          const requestedNewEndTime = calculateEndTime(newStartTime);
          const startMinutes =
            parseInt(newStartTime.split(":")[0]) * 60 +
            parseInt(newStartTime.split(":")[1]);
          const endMinutes =
            parseInt(requestedNewEndTime.split(":")[0]) * 60 +
            parseInt(requestedNewEndTime.split(":")[1]);

          if (endMinutes <= startMinutes) {
            return res.status(400).json({
              message:
                "L'heure de fin souhaitée doit être après l'heure de début de reprogrammation.",
            });
          }

          // ✅ On récupère le créneau AVANT de le supprimer
          const previousSlot = await AuditionSlot.findOne({
            candidate: candidateId,
          });

          candidate.memberstatus = "Pending";
          candidate.convocationStatus = "RescheduledSameDay";
          candidate.requestedNewTime = newStartTime;
          candidate.requestedNewEndTime = requestedNewEndTime;
          candidate.rescheduleReason = reason || null;
          candidate.convocationResponseDate = responseDate;
          candidate.testDate = null;

          // ✅ Archive de l'ancien créneau — pour "same_day", c'est aussi CETTE date qu'il faudra reprogrammer
          candidate.previousSlotDate = previousSlot?.date || null;
          candidate.previousSlotStartTime = previousSlot?.startTime || null;
          candidate.previousSlotEndTime = previousSlot?.endTime || null;

          await candidate.save();

          await AuditionSlot.deleteOne({ candidate: candidateId });

          return res.status(200).json({
            message:
              "Votre demande de nouveau créneau a été envoyée. Vous retournez en attente de programmation.",
            status: "rescheduled_same_day",
          });
        } else {
          return res
            .status(400)
            .json({ message: "Type de reprogrammation invalide." });
        }

      default:
        return res.status(400).json({ message: "Action invalide." });
    }
  } catch (error) {
    console.error("Error handling convocation response:", error);
    return res.status(500).json({
      message: "Erreur serveur lors du traitement de votre réponse.",
    });
  }
};

// GET: Get available time slots for the same audition date
export const getAvailableTimes = async (req, res) => {
  try {
    const { candidateId } = req.params;

    const currentSlot = await AuditionSlot.findOne({ candidate: candidateId });
    if (!currentSlot) {
      return res.status(404).json({
        message: "Créneau d'audition introuvable.",
        error: "SLOT_NOT_FOUND",
      });
    }

    let auditionParamsForCheck = null;
    if (currentSlot.paramId) {
      auditionParamsForCheck = await AuditionParams.findById(
        currentSlot.paramId,
      );
    } else {
      auditionParamsForCheck = await AuditionParams.findOne().sort({
        createdAt: -1,
      });
    }

    if (
      auditionParamsForCheck &&
      auditionParamsForCheck.closingDate &&
      new Date() > new Date(auditionParamsForCheck.closingDate)
    ) {
      return res.status(403).json({
        message: "La date de clôture des auditions est dépassée.",
        status: "expired",
      });
    }

    const auditionDate = currentSlot.date;

    const auditionParams = await AuditionParams.findOne({
      startDate: { $lte: auditionDate },
      endDate: { $gte: auditionDate },
    });

    if (!auditionParams) {
      return res.status(404).json({
        message: "Paramètres d'audition introuvables pour cette date.",
        error: "PARAMS_NOT_FOUND",
      });
    }

    // Toutes les heures théoriques (inchangé)
    const allSlots = generateTimeSlotsWithPause(
      auditionParams.sessionStartTime,
      auditionParams.sessionEndTime,
      auditionParams.debutPause,
      auditionParams.finPause,
    );

    // ✅ CORRECTIF : compter les candidats déjà présents sur chaque heure, ce jour-là
    const slotsOnDate = await AuditionSlot.find({
      date: auditionDate,
      candidate: { $ne: candidateId },
    }).select("startTime");

    const countByTime = {};
    slotsOnDate.forEach((slot) => {
      countByTime[slot.startTime] = (countByTime[slot.startTime] || 0) + 1;
    });

    // ✅ Ne garder que les heures qui ont encore de la place
    const availableSlots = allSlots.filter(
      (time) => (countByTime[time] || 0) < auditionParams.candidateCount,
    );

    return res.status(200).json({
      availableSlots: availableSlots,
      sessionInfo: {
        sessionStartTime: auditionParams.sessionStartTime,
        sessionEndTime: auditionParams.sessionEndTime,
        debutPause: auditionParams.debutPause,
        finPause: auditionParams.finPause,
        date: auditionDate.toISOString().split("T")[0],
      },
      statistics: {
        totalAvailableSlots: availableSlots.length,
        currentSlot: currentSlot.startTime,
      },
    });
  } catch (error) {
    console.error("❌ Error fetching available times:", error);
    return res.status(500).json({
      message:
        "Erreur serveur lors de la récupération des créneaux disponibles.",
      error: error.message,
    });
  }
};

// 🎯 HELPER FUNCTION: Generate time slots excluding pause
const generateTimeSlotsWithPause = (
  sessionStart,
  sessionEnd,
  debutPause,
  finPause,
) => {
  const slots = [];

  try {
    // Parse session times
    const [startHour, startMinute] = sessionStart.split(":").map(Number);
    const [endHour, endMinute] = sessionEnd.split(":").map(Number);

    // Parse pause times (if they exist)
    let pauseStartMinutes = null;
    let pauseEndMinutes = null;

    if (debutPause && finPause) {
      const [pauseStartHour, pauseStartMin] = debutPause.split(":").map(Number);
      const [pauseEndHour, pauseEndMin] = finPause.split(":").map(Number);
      pauseStartMinutes = pauseStartHour * 60 + pauseStartMin;
      pauseEndMinutes = pauseEndHour * 60 + pauseEndMin;
    }

    // Convert to minutes for easier comparison
    const sessionStartMinutes = startHour * 60 + startMinute;
    const sessionEndMinutes = endHour * 60 + endMinute;

    // Generate hourly slots (60-minute intervals)
    for (
      let minutes = sessionStartMinutes;
      minutes < sessionEndMinutes;
      minutes += 60
    ) {
      // 🎯 Skip if this time is during pause
      if (pauseStartMinutes !== null && pauseEndMinutes !== null) {
        if (minutes >= pauseStartMinutes && minutes < pauseEndMinutes) {
          continue; // Skip pause time
        }
      }

      const hour = Math.floor(minutes / 60);
      const minute = minutes % 60;
      const timeString = `${hour.toString().padStart(2, "0")}:${minute.toString().padStart(2, "0")}`;

      slots.push(timeString);
    }

    return slots;
  } catch (error) {
    console.error("❌ Error generating time slots:", error);
    return [];
  }
};

// 🎯 NEW: 24h Reminder System
export const processReminderSystem = async () => {
  try {
    const now = new Date();
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    // Find candidates who received convocation more than 24h ago and haven't responded
    const candidatesForReminder = await User.find({
      convocationStatus: "Sent",
      role: "candidate",
      convocationResponseDate: { $exists: false },
      updatedAt: { $lt: yesterday }, // Last updated more than 24h ago
    });

    let remindersSent = 0;
    let movedToPending = 0;

    for (const candidate of candidatesForReminder) {
      try {
        // Get candidate's audition slot
        const auditionSlot = await AuditionSlot.findOne({
          candidate: candidate._id,
        });

        if (!auditionSlot) {
          continue;
        }

        const auditionDate = new Date(auditionSlot.date);
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        auditionDate.setHours(0, 0, 0, 0);

        // Check if audition is today
        if (auditionDate.getTime() === today.getTime()) {
          // Move to Pending and remove audition slot
          await User.findByIdAndUpdate(candidate._id, {
            memberstatus: "Pending",
            convocationStatus: "Expired",
            convocationResponseDate: new Date(),
          });

          await AuditionSlot.deleteOne({ candidate: candidate._id });
          movedToPending++;
        } else {
          // Check if reminder already sent
          if (candidate.reminderSent) {
            continue;
          }

          // Send reminder email
          const emailData = createReminderEmailTemplate({
            firstName: candidate.firstName,
            lastName: candidate.lastName,
            candidateId: candidate._id,
            assignedDate: auditionSlot.date,
            assignedTime: auditionSlot.startTime,
            assignedEndTime: auditionSlot.endTime,
          });

          await sendNotification({
            email: candidate.email,
            subject: emailData.subject,
            htmlContent: emailData.htmlContent,
            attachments: emailData.attachments,
          });

          // Update reminder sent status
          await User.findByIdAndUpdate(candidate._id, {
            reminderSent: true,
            reminderSentDate: new Date(),
          });

          remindersSent++;
        }
      } catch (error) {
        console.error(
          `❌ Error processing candidate ${candidate._id}:`,
          error.message,
        );
      }
    }

    return { remindersSent, movedToPending };
  } catch (error) {
    console.error("💥 Reminder system failed:", error);
    throw error;
  }
};

// 🎯 UTILITY: Calculate end time (helper for other functions)
export const calculateEndTime = (startTime) => {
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
