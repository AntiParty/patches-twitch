import { DataTypes, type QueryInterface } from 'sequelize';
import logger from '@/util/logger';

/** Adds the Steam profile column to a Cheaters table created before it existed. */
export async function migrateCheaters(queryInterface: QueryInterface): Promise<void> {
  const hasColumn = async () => {
    const table = await queryInterface.describeTable('Cheaters').catch(() => null);
    return table === null || Boolean(table.steam_id);
  };
  if (await hasColumn()) return;
  try {
    logger.info('[Migration] Adding steam_id column to Cheaters table...');
    await queryInterface.addColumn('Cheaters', 'steam_id', { type: DataTypes.STRING, allowNull: true });
  } catch (error) {
    // The web and bot processes boot together, so the other one may have just added it.
    if (!(await hasColumn())) throw error;
  }
}
