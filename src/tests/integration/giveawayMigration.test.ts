import { strict as assert } from 'assert';
import { DataTypes, QueryTypes, Sequelize } from 'sequelize';
import { migrateGiveaways } from '@/scripts/migrate_giveaways';

describe('migrateGiveaways', () => {
  it('adds the history columns to an existing table, keeping its rows', async () => {
    const sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
    const queryInterface = sequelize.getQueryInterface();
    await queryInterface.createTable('Giveaways', {
      id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
      channel: { type: DataTypes.STRING, allowNull: false },
      type: { type: DataTypes.STRING, allowNull: false },
      status: { type: DataTypes.STRING, allowNull: false, defaultValue: 'open' },
      target_winner_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
      winners_json: { type: DataTypes.TEXT, allowNull: false, defaultValue: '[]' },
      max_per_user_per_stream: { type: DataTypes.INTEGER, allowNull: true },
    });
    const winners = '[{"userId":"u1","username":"User1","slot":1}]';
    await queryInterface.bulkInsert('Giveaways', [
      { channel: 'old', type: 'ticket', status: 'closed', winners_json: winners },
    ]);

    await migrateGiveaways(queryInterface);
    await migrateGiveaways(queryInterface);

    const rows = await sequelize.query('SELECT * FROM Giveaways', { type: QueryTypes.SELECT }) as any[];
    assert.equal(rows.length, 1);
    assert.equal(rows[0].winners_json, winners);
    assert.equal(rows[0].round_number, 1);
    assert.equal(rows[0].rerolls_json, '[]');
    assert.equal(rows[0].reward_cleanup_json, '[]');
    await sequelize.close();
  });
});
