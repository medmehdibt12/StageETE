// models/Survey.js
import mongoose from 'mongoose';

const { Schema } = mongoose;
const { ObjectId } = Schema.Types;

// ─── Sous-schéma : options d'une question ────────────────────────────────────
const OptionSchema = new Schema(
  {
    valeur: { type: String, required: true },
    label:  { type: String, required: true },
  },
  { _id: false }
);

// ─── Sous-schéma : une question ──────────────────────────────────────────────
const QuestionSchema = new Schema(
  {
    id:          { type: String, required: true },
    texte:       { type: String, required: true },
    type:        {
      type: String,
      enum: ['texte', 'radio', 'checkbox', 'date', 'select'],
      required: true,
    },
    options:     { type: [OptionSchema], default: [] },
    obligatoire: { type: Boolean, default: false },
  },
  { _id: false }
);

// ─── Schéma principal : Survey ───────────────────────────────────────────────
const SurveySchema = new Schema(
  {
    titre:       { type: String, required: true, trim: true },
    description: { type: String, trim: true },
    type:        {
      type: String,
      enum: ['disponibilite', 'voyage', 'restaurant', 'autre'],
      required: true,
    },
    statut: {
      type: String,
      enum: ['brouillon', 'actif', 'clos'],
      default: 'brouillon',
    },
    dateDebut: { type: Date },
    dateFin:   { type: Date },

    questions: { type: [QuestionSchema], default: [] },

    // [] = sondage ouvert à tous les pupitres
    ciblePupitres: {
      type: [String],
      default: [],
      // valeurs possibles : 'soprano', 'alto', 'ténor', 'basse'
    },

    createdBy: {
      type: ObjectId,
      ref: 'User',
      required: true,
    },

    metadata: { type: Schema.Types.Mixed },
  },
  { timestamps: true }
);

// ─── Index utiles ────────────────────────────────────────────────────────────
SurveySchema.index({ statut: 1 });
SurveySchema.index({ createdBy: 1 });
SurveySchema.index({ type: 1 });

export default mongoose.model('Survey', SurveySchema);
